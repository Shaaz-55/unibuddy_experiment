import {
  randomBytes,
  randomInt,
  createHmac,
  timingSafeEqual,
} from 'node:crypto';
import { z } from 'zod';
import { getCollegeByName } from '../src/data/colleges.js';
import { filterMentors } from '../src/lib/mentors.js';
export function check(ok, message = 'Access denied', status = 403) {
  if (!ok) throw Object.assign(new Error(message), { publicStatus: status });
}
export const uuid = z.uuid();
const text = (n) => z.string().trim().min(1).max(n);
const profile = z.object({
  name: text(80).min(2),
  year: z.enum(['1st yr', '2nd yr', '3rd yr', '4th yr']),
  bio: z.string().trim().max(1000).default(''),
  branch: z.string().trim().max(120).default(''),
  available: z.boolean().default(true),
  interests: z.array(text(60)).min(1).max(30),
});
export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(254)
  .email()
  .regex(
    /^[a-z0-9_+.'%-]{1,64}@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+edu\.in$/,
  );
export const rows = async (db, sql, args = []) =>
  (await db.query(sql, args)).rows;
export const one = async (...args) => (await rows(...args))[0];
const directory = `select u.id,u.role,u.college,p.name,p.year,p.bio,p.branch,p.available,array(select skill from skills where id=u.id order by skill) interests from users u join profiles p using(id) where not disabled`;
async function save(tx, id, p) {
  await tx.query(
    'insert into profiles(id,name,year,bio,branch,available) values($1,$2,$3,$4,$5,$6) on conflict(id) do update set name=$2,year=$3,bio=$4,branch=$5,available=$6',
    [id, p.name, p.year, p.bio, p.branch, p.available],
  );
  await tx.query('delete from skills where id=$1', [id]);
  for (const skill of new Set(p.interests))
    await tx.query('insert into skills values($1,$2)', [id, skill]);
}
export function service(db, secret, mail) {
  check(secret?.length >= 32, 'Missing server secret', 500);
  const hash = (s) => createHmac('sha256', secret).update(s).digest('hex');
  async function limit(key, n, seconds) {
    const r = await one(
      db,
      `insert into limits(key,expires) values($1,now()+$2*interval '1 second') on conflict(key) do update set n=case when limits.expires<=now() then 1 else limits.n+1 end,expires=case when limits.expires<=now() then excluded.expires else limits.expires end returning n`,
      [hash(key), seconds],
    );
    check(r.n <= n, 'Too many requests. Try later.', 429);
  }
  async function code(input, ip) {
    const email = emailSchema.parse(input.email);
    await limit('send:' + ip, 15, 900);
    await limit(email, 3, 900);
    const pin = String(randomInt(10000000, 100000000));
    await db.query(
      "insert into codes values($1,$2,now()+interval '10 minutes',0) on conflict(email) do update set digest=$2,expires=excluded.expires,attempts=0",
      [email, hash(email + ':' + pin)],
    );
    try {
      await mail(email, pin);
    } catch (err) {
      await db.query('delete from codes where email=$1 and digest=$2', [
        email,
        hash(email + ':' + pin),
      ]);
      throw err;
    }
  }
  async function verify(input) {
    const email = emailSchema.parse(input.email);
    const pin = z
      .string()
      .regex(/^\d{8}$/)
      .parse(input.code);
    const token = randomBytes(32).toString('hex');
    const result = await db.transaction(async (tx) => {
      const c = await one(
        tx,
        'update codes set attempts=attempts+1 where email=$1 and expires>now() and attempts<5 returning digest',
        [email],
      );
      if (
        !c ||
        !timingSafeEqual(
          Buffer.from(c.digest),
          Buffer.from(hash(email + ':' + pin)),
        )
      )
        return false;
      await tx.query('delete from codes where email=$1', [email]);
      let u = await one(tx, 'select * from users where email=$1', [email]);
      if (!u) {
        if (!input.profile) return 'register';
        const p = profile
          .extend({ role: z.enum(['junior', 'senior']), college: text(140) })
          .parse(input.profile);
        const college = getCollegeByName(p.college)?.name || p.college;
        await tx.query(
          'insert into colleges(name) values($1) on conflict do nothing',
          [college],
        );
        u = await one(
          tx,
          'insert into users(email,role,college) values($1,$2,$3) returning *',
          [email, p.role, college],
        );
        await save(tx, u.id, p);
      }
      if (u.disabled) return false;
      await tx.query(
        "insert into sessions values($1,$2,now()+interval '12 hours')",
        [hash(token), u.id],
      );
      return true;
    });
    check(result !== 'register', 'Create a campus pass first.', 400);
    check(result, 'Invalid or expired code. Request a new one if needed.', 401);
    return token;
  }
  async function session(token) {
    check(token, 'Sign in first.', 401);
    const u = await one(
      db,
      directory +
        ' and u.id=(select student from sessions where token=$1 and expires>now())',
      [hash(token)],
    );
    check(u, 'Session ended. Sign in again.', 401);
    return {
      ...u,
      email: (await one(db, 'select email from users where id=$1', [u.id]))
        .email,
    };
  }
  async function update(user, input) {
    check(
      !input.college || input.college === user.college,
      'Contact the owner to change your campus.',
    );
    const p = profile.parse({ ...user, ...input });
    await db.transaction((tx) => save(tx, user.id, p));
  }
  async function action(user, a) {
    const id = user.id;
    return db.transaction(async (tx) => {
      if (a.type === 'request') {
        const peer = await one(
          tx,
          'select role,available from users join profiles using(id) where id=$1 and not disabled for update of profiles',
          [uuid.parse(a.peerId)],
        );
        check(
          peer &&
            peer.role !== user.role &&
            (peer.role !== 'senior' || peer.available),
          'This request is unavailable.',
        );
        const c = await one(
          tx,
          'insert into connections(src,dst) values($1,$2) on conflict do nothing returning id',
          [id, a.peerId],
        );
        check(c, 'Already connected or pending.', 409);
        await tx.query(
          "insert into notifications(student,thread,event) values($1,$2,'request')",
          [a.peerId, c.id],
        );
        return [id, a.peerId];
      }
      const c = await one(
        tx,
        'select * from connections where id=$1 and $2 in(src,dst) for update',
        [uuid.parse(a.connectionId), id],
      );
      check(c);
      const peer = c.src === id ? c.dst : c.src;
      if (a.type === 'remove')
        await tx.query('delete from connections where id=$1', [c.id]);
      else if (a.type === 'accept') {
        check(c.dst === id && !c.accepted);
        await tx.query('update connections set accepted=now() where id=$1', [
          c.id,
        ]);
        await tx.query(
          "insert into notifications(student,thread,event) values($1,$2,'accepted')",
          [peer, c.id],
        );
      } else {
        check(c.accepted);
        if (a.type === 'send')
          await tx.query(
            'insert into messages(thread,sender,client,body) values($1,$2,$3,$4) on conflict do nothing',
            [c.id, id, uuid.parse(a.client), text(2000).parse(a.text)],
          );
        else if (a.type === 'read')
          await tx.query(
            'update messages set seen=now() where thread=$1 and sender<>$2 and seen is null',
            [c.id, id],
          );
        else check(false);
      }
      return [id, peer];
    });
  }
  async function network({ id }) {
    return db.transaction(async (tx) => {
      const profiles = await rows(
        tx,
        directory +
          " and (role='senior' or u.id=$1 or (select role from users where id=$1)='senior')",
        [id],
      );
      const connections = await rows(
        tx,
        `select id,src "from",dst "to",case when accepted is null then 'pending' else 'accepted' end status,(extract(epoch from created)*1000)::float8 "createdAt",(extract(epoch from accepted)*1000)::float8 "acceptedAt" from connections where $1 in(src,dst)`,
        [id],
      );
      const messages = await rows(
        tx,
        `select m.id,thread "connectionId",sender "senderId",body "text",(extract(epoch from m.created)*1000)::float8 "createdAt",(extract(epoch from seen)*1000)::float8 "readAt" from messages m join connections c on thread=c.id where accepted is not null and $1 in(src,dst) order by m.created`,
        [id],
      );
      return {
        profiles: profiles.map((p) => ({ ...p, skills: p.interests })),
        connections,
        messages,
        notifications: await rows(
          tx,
          'select * from notifications where student=$1 order by created desc limit 50',
          [id],
        ),
      };
    });
  }
  return {
    code,
    verify,
    session,
    limit,
    action,
    update,
    network,
    logout: (token) =>
      db.query('delete from sessions where token=$1', [hash(token)]),
    mentors: async (filters) =>
      filterMentors(await rows(db, directory + " and role='senior'"), filters),
  };
}
