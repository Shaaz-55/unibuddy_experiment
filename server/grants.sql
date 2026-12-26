revoke create on schema public from public;
grant usage on schema public to unibuddy_runtime;
grant select,insert on users,colleges,stories,reports,comments,mutes to unibuddy_runtime;

grant select,insert,update on profiles,media,connections,messages,reviews to unibuddy_runtime;
grant delete on connections to unibuddy_runtime;
grant select,insert,delete on skills,likes,sessions to unibuddy_runtime;
grant select,insert on notifications to unibuddy_runtime;
grant select,insert,update,delete on codes,limits to unibuddy_runtime;
grant select on places to unibuddy_runtime;
