import { z } from 'zod';
import { one, rows, check, uuid } from './service.js';
import { mkdir, rm } from 'node:fs/promises';
import { fork } from 'node:child_process';
import { home } from './db.js';

export const dir = home + '/media/';
const visibility = `s.college=$1 and not s.hidden and not u.disabled and split_part(u.email,'@',2)=$2 and not exists(select 1 from mutes where student=$3 and author=s.author)`;
const scope = (u) => [u.college, u.email.split('@')[1], u.id];
export async function feed(db, u, id) {
  const list = await rows(
    db,
    `select s.id,s.caption,s.author "authorId",p.name "authorName",p.year "authorYear",m.kind "type",
(select count(*)::int from likes where story=s.id) likes,exists(select 1 from likes where story=s.id and student=$3) liked,
coalesce((select json_agg(json_build_object('id',c.id,'name',cp.name,'text',c.body) order by c.created desc) from comments c join profiles cp on cp.id=c.student where c.story=s.id),'[]') comments
from stories s join media m using(id) join users u on u.id=s.author join profiles p on p.id=s.author where ${visibility} and ($4::uuid is null or s.id=$4) and m.status='ready' order by s.created desc limit 100`,
    [...scope(u), id || null],
  );
  return list.map((s) => ({
    ...s,
    src: '/api/media/' + s.id,
    poster: '/api/media/' + s.id + '/preview',
    authorInitials: s.authorName.slice(0, 2).toUpperCase(),
  }));
}
export async function interact(db, u, a) {
  const s = (await feed(db, u, uuid.parse(a.id)))[0];
  check(s);
  const args = [s.id, u.id];
  switch (a.type) {
    case 'like':
      return db.query(
        z.boolean().parse(a.liked)
          ? 'insert into likes values($1,$2) on conflict do nothing'
          : 'delete from likes where story=$1 and student=$2',
        args,
      );
    case 'comment':
      return db.query(
        'insert into comments(story,student,body) values($1,$2,$3)',
        [...args, z.string().trim().min(1).max(1000).parse(a.text)],
      );
    case 'mute':
      return db.query(
        'insert into mutes values($1,$2) on conflict do nothing',
        [u.id, s.authorId],
      );
    case 'report':
      return db.query(
        'insert into reports(story,student) values($1,$2) on conflict do nothing',
        args,
      );
    default:
      check(false);
  }
}
export async function authorize(db, u) {
  return one(db, 'insert into media(owner) values($1) returning id', [u.id]);
}
let processing = false;
export async function upload(db, u, id, bytes, store) {
  check(
    Buffer.isBuffer(bytes) && bytes.length > 0 && bytes.length <= 20971520,
    'Invalid size',
    400,
  );
  check(!processing, 'Media worker busy. Try again.', 503);
  processing = true;
  try {
    check(
      await one(
        db,
        "update media set status='processing',bytes=$3 where id=$1 and owner=$2 and status='pending' and created>now()-interval '5 minutes' returning id",
        [uuid.parse(id), u.id, bytes.length],
      ),
    );
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const path = dir + id;
    try {
      const kind = await processMedia(bytes, path);
      if (store) await store.store(id, dir, kind);
      await db.query("update media set status='ready',kind=$2 where id=$1", [
        id,
        kind,
      ]);
    } catch {
      await Promise.all(
        [path, path + '.jpg'].map((f) => rm(f, { force: true })),
      );
      await db.query("update media set status='failed' where id=$1", [id]);
      check(false, 'Unsupported or invalid media.', 400);
    }
  } finally {
    processing = false;
  }
}
function processMedia(bytes, path) {
  return new Promise((resolve, reject) => {
    const child = fork(new URL('worker.js', import.meta.url), [], {
      env: { PATH: process.env.PATH },
      execArgv: ['--max-old-space-size=192'],
      serialization: 'advanced',
      timeout: 85000,
    });
    child.once('error', reject);
    child.once('message', resolve);
    child.once('exit', () => reject(Error('Processing failed')));
    child.send({ bytes, path });
  });
}
export async function publish(db, u, a) {
  const id = uuid.parse(a.id);
  check(
    await one(
      db,
      `insert into stories(id,author,college,caption) select id,owner,$3,$4 from media where id=$1 and owner=$2 and status='ready' on conflict do nothing returning id`,
      [id, u.id, u.college, z.string().trim().max(1000).parse(a.caption)],
    ),
  );
  return (await feed(db, u, id))[0];
}
export async function places(db, u) {
  return rows(
    db,
    `select p.*,minutes "walkMinutes",count(r.rating)::int "reviewCount",coalesce(round(avg(r.rating),1),0)::float8 rating,
coalesce(json_agg(json_build_object('reviewer',pr.name,'year',pr.year,'rating',r.rating,'text',r.body)) filter(where r.student is not null),'[]') reviews
from places p left join reviews r on r.place=p.id left join profiles pr on pr.id=r.student where college=$1 group by p.id`,
    [u.college],
  );
}
export async function review(db, u, a) {
  check(
    await one(
      db,
      'insert into reviews select id,$2,$3::int,$4 from places where id=$1 and college=$5 on conflict(place,student) do update set body=$4,rating=$3 returning place',
      [
        uuid.parse(a.id),
        u.id,
        z.int().min(1).max(5).parse(a.rating),
        z.string().trim().min(1).max(500).parse(a.text),
        u.college,
      ],
    ),
  );
}
