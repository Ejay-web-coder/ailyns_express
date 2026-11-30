-- Delivery is within Mamburao, Occidental Mindoro only, enforced by the database too.
--
-- The app already fixes the municipality and province and refuses map pins outside Mamburao. These
-- triggers make the database refuse them as well, so a request sent around the app can't order to
-- another town either:
--
-- * Orders: the municipality must be Mamburao and the province Occidental Mindoro (an empty
--   province is filled in). A drop-off pin, whether sent with the order or added later through
--   customer_set_drop_off(), must be inside Mamburao's boundary.
-- * Customer profiles: a saved municipality or province other than Mamburao / Occidental Mindoro is
--   refused. Clearing them is allowed. Riders and admins aren't affected.
--
-- Existing rows aren't checked or changed: an old order or profile from another town keeps working
-- until its municipality, province or pin is edited. Doesn't touch place_order(). Safe to run again.

-- ---------------------------------------------------------------- the boundary
-- Mamburao's municipal boundary as {lat, lng} points: OpenStreetMap relation 6517240, simplified to
-- about 100 m. Keep it the same as MAMBURAO_BOUNDARY in src/lib/serviceArea.ts. The western edge
-- follows the municipal waters out in the bay.
create or replace function public.in_mamburao(p_lat double precision, p_lng double precision)
returns boolean
language plpgsql immutable parallel safe set search_path = ''
as $$
declare
  v_ring constant double precision[] := '{
    {13.189,120.3891},{13.1673,120.3972},{13.1486,120.408},{13.1281,120.4255},{13.1136,120.4432},{13.1026,120.462},
    {13.0963,120.4771},{13.0894,120.5056},{13.0881,120.5301},{13.0785,120.5463},{13.0724,120.5602},{13.0965,120.6151},
    {13.1329,120.6826},{13.1386,120.6886},{13.1395,120.6907},{13.1366,120.6952},{13.1368,120.6976},{13.1425,120.7114},
    {13.1495,120.7176},{13.1507,120.7213},{13.1602,120.7248},{13.1645,120.7346},{13.1845,120.7411},{13.1878,120.7489},
    {13.1945,120.7499},{13.1996,120.7563},{13.2049,120.7555},{13.215,120.7699},{13.2245,120.7741},{13.2319,120.7707},
    {13.2408,120.7693},{13.2469,120.7731},{13.2418,120.7808},{13.2423,120.7861},{13.2462,120.7937},{13.2564,120.7989},
    {13.2698,120.8141},{13.2762,120.8103},{13.3097,120.7455},{13.3161,120.7387},{13.3157,120.7331},{13.3128,120.7321},
    {13.3144,120.7272},{13.3107,120.7208},{13.3149,120.7196},{13.3153,120.7156},{13.3137,120.7125},{13.32,120.7069},
    {13.3188,120.7031},{13.3243,120.7007},{13.323,120.6953},{13.3257,120.6927},{13.3283,120.6848},{13.3253,120.6786},
    {13.3189,120.6782},{13.3214,120.6737},{13.3195,120.67},{13.3153,120.6712},{13.3121,120.668},{13.2766,120.652},
    {13.294,120.6004},{13.2786,120.574},{13.2587,120.5465},{13.2549,120.5447},{13.2564,120.5419},{13.2501,120.5345},
    {13.2508,120.5301},{13.2468,120.5125},{13.2434,120.5054},{13.2374,120.4985},{13.2232,120.4622}
  }';
  v_n constant integer := array_length(v_ring, 1);
  v_j integer := v_n;
  v_inside boolean := false;
  yi double precision;
  xi double precision;
  yj double precision;
  xj double precision;
begin
  if p_lat is null or p_lng is null or p_lat = 'NaN' or p_lng = 'NaN' then
    return false;
  end if;
  -- Ray casting: count how many boundary edges a line going east from the point crosses.
  for i in 1 .. v_n loop
    yi := v_ring[i][1];
    xi := v_ring[i][2];
    yj := v_ring[v_j][1];
    xj := v_ring[v_j][2];
    if (yi > p_lat) <> (yj > p_lat) and p_lng < (xj - xi) * (p_lat - yi) / (yj - yi) + xi then
      v_inside := not v_inside;
    end if;
    v_j := i;
  end loop;
  return v_inside;
end $$;

comment on function public.in_mamburao(double precision, double precision) is
  'True when the point is inside Mamburao, Occidental Mindoro (same boundary as src/lib/serviceArea.ts).';

-- ---------------------------------------------------------------- orders
create or replace function public.orders_mamburao_only()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  if tg_op = 'INSERT' or new.city is distinct from old.city or new.province is distinct from old.province then
    if lower(btrim(coalesce(new.city, ''))) <> 'mamburao' then
      raise exception 'We only deliver within Mamburao, Occidental Mindoro';
    end if;
    if lower(btrim(coalesce(new.province, ''))) not in ('', 'occidental mindoro') then
      raise exception 'We only deliver within Mamburao, Occidental Mindoro';
    end if;
    new.city := 'Mamburao';
    new.province := 'Occidental Mindoro';
  end if;

  if (new.dest_lat is not null or new.dest_lng is not null)
     and (tg_op = 'INSERT' or new.dest_lat is distinct from old.dest_lat or new.dest_lng is distinct from old.dest_lng)
     and not public.in_mamburao(new.dest_lat, new.dest_lng) then
    raise exception 'That drop-off pin is outside Mamburao. We only deliver within Mamburao, Occidental Mindoro';
  end if;

  return new;
end $$;

drop trigger if exists orders_mamburao_only on public.orders;
create trigger orders_mamburao_only
  before insert or update of city, province, dest_lat, dest_lng on public.orders
  for each row execute function public.orders_mamburao_only();

-- ---------------------------------------------------------------- customer profiles
create or replace function public.profiles_mamburao_only()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  if new.role = 'customer'
     and (tg_op = 'INSERT' or new.city is distinct from old.city or new.province is distinct from old.province) then
    if lower(btrim(coalesce(new.city, ''))) not in ('', 'mamburao')
       or lower(btrim(coalesce(new.province, ''))) not in ('', 'occidental mindoro') then
      raise exception 'We only deliver within Mamburao, Occidental Mindoro';
    end if;
  end if;
  return new;
end $$;

drop trigger if exists profiles_mamburao_only on public.profiles;
create trigger profiles_mamburao_only
  before insert or update of city, province on public.profiles
  for each row execute function public.profiles_mamburao_only();

-- Trigger functions aren't meant to be called directly.
revoke execute on function public.orders_mamburao_only() from public, anon, authenticated;
revoke execute on function public.profiles_mamburao_only() from public, anon, authenticated;
