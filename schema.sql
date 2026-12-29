create table events (
  id bigint generated always as identity primary key,
  title text not null,
  venue text not null,
  starts_at timestamptz not null,
  seats int not null check (seats > 0)
);
create table registrations (
  id bigint generated always as identity primary key,
  event_id bigint not null references events(id) on delete cascade,
  name text not null,
  roll_no text not null default '',
  email text not null,
  created_at timestamptz default now(),
  unique (event_id, email)
);
-- direct public access band; sirf server (service key) access karega
alter table events enable row level security;
alter table registrations enable row level security;

create view event_list with (security_invoker = true) as
select e.*, e.seats - count(r.id) as seats_left
from events e left join registrations r on r.event_id = e.id
group by e.id;

grant usage on schema public to service_role;
grant select, insert, update, delete on table events, registrations to service_role;
grant select on event_list to service_role;
grant usage, select on all sequences in schema public to service_role;

-- overbooking rokne ke liye
create function check_seats() returns trigger language plpgsql as $$
declare total int;
begin
  select seats into total from events where id = new.event_id for update;
  if (select count(*) from registrations where event_id = new.event_id) >= total then
    raise exception 'EVENT_FULL';
  end if;
  return new;
end $$;
create trigger seats_guard before insert on registrations
for each row execute function check_seats();

insert into events (title, venue, starts_at, seats) values
('Code Sprint Hackathon', 'Lab 3, CS Block', '2027-01-16 10:00+05:30', 60),
('Sufi Night', 'Open Air Theatre', '2027-01-23 18:30+05:30', 200),
('Startup Pitch Day', 'Seminar Hall', '2027-02-06 11:00+05:30', 80);
