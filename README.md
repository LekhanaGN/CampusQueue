# CampusQueue

Smart Queue and Appointment Management System for Colleges.

## Features
- Student, staff and admin dashboards
- Online appointment booking
- Digital queue token generation
- Real-time queue tracking
- Estimated waiting time
- Queue analytics

## Phase 7 – Staff Dashboard and Queue Operations

Phase 7 adds:
- Staff login to the existing role-based dashboard
- Assigned-service overview and statistics
- Assigned-service appointment listing with filters
- FIFO queue management
- Atomic call-next, complete and skip operations
- Serving and completion timestamps

Phase 7 does not enable public staff registration, the admin dashboard or Socket.IO real-time updates.

## Phase 7 database migration

### Exact SQL execution order

For a fresh database, execute these files once in this order:

1. `database/schema.sql`
2. `database/auth.sql`
3. `database/appointments.sql`
4. `database/queue.sql`
5. `database/security-hardening.sql`
6. `database/staff.sql`

For an existing database that already ran the Phase 5 and Phase 6 migrations:

1. Run `database/security-hardening.sql`
2. Run `database/staff.sql`

Do not rerun `database/schema.sql` against an existing database. The security
migration and staff migration only add or replace objects and do not delete
existing records.

Open the Supabase SQL Editor and run each file in the order above.

```sql
database/staff.sql
```

The migration adds staff RLS policies and secure staff queue RPC functions.
It does not recreate existing tables or delete existing data.

`database/security-hardening.sql` removes direct student UPDATE access for
queues and appointments. Student cancellation remains available through
`cancel_queue_token()` and `cancel_appointment()`.

### Provision a test staff account

1. Create or register a normal user.
2. In Supabase, open the `profiles` table.
3. Change that user's `role` from `student` to `staff`.

Example using a clearly marked placeholder user ID:

```sql
UPDATE public.profiles
SET role = 'staff'
WHERE id = '00000000-0000-0000-0000-000000000000';
```

Do not hardcode credentials or automatically promote users.

### Assign a staff member to a service

Replace the placeholder IDs with real values from `profiles.id` and `services.id`:

```sql
INSERT INTO public.staff_services (staff_id, service_id)
VALUES (
    '00000000-0000-0000-0000-000000000000',
    1
)
ON CONFLICT (staff_id, service_id) DO NOTHING;
```

### Staff API endpoints

- `GET /api/staff/dashboard`
- `GET /api/staff/services`
- `GET /api/staff/appointments`
- `GET /api/staff/queue/:serviceId`
- `POST /api/staff/queue/:serviceId/call-next`
- `PATCH /api/staff/queue/:id/complete`
- `PATCH /api/staff/queue/:id/skip`

All endpoints require a valid staff JWT.

## Running the project

```bash
npm install
npm start
```

Open `http://localhost:3000` and log in with a provisioned staff account.

## Manual Phase 7 testing

1. Confirm a student cannot open `/staff.html` or call staff endpoints.
2. Confirm an unauthenticated request receives `401`.
3. Confirm a staff member sees only assigned services.
4. Confirm staff cannot call next for an unrelated service.
5. Join the queue in a student session and use Call Next.
6. Confirm two simultaneous Call Next requests cannot create two serving tokens.
7. Complete or skip the serving token and refresh the queue.
8. Confirm only supported appointment statuses are accepted.
9. Confirm existing student appointment and queue flows still work.

## Phase 8 – Real-time Queue Updates

Phase 8 adds authenticated Socket.IO notifications after successful REST queue
mutations. REST APIs and Supabase RPC functions remain the source of truth.
The socket layer does not perform queue mutations.

### Socket authentication

The browser sends the existing Supabase access token in the Socket.IO
`auth` handshake. The server validates the token with Supabase Auth, loads the
profile and accepts the connection only for a recognized role. Access tokens are
not placed in URLs or emitted to clients.

### Rooms and event names

- Private rooms use `user:<profile-id>`.
- Shared service rooms use `service:<service-id>`.
- Students may join active-service rooms.
- Staff may join only services listed in `staff_services`.
- `queue:subscribe` joins an authorized service room.
- `queue:unsubscribe` leaves a service room.
- `queue:updated` is sent to a shared service room or private user room.
- `queue:personal-updated` sends terminal queue feedback to the affected student.

Notifications contain only service ID, date, change type and timestamp. Student
names and database records are not broadcast in shared rooms.

When notified, dashboards call their existing authorized REST endpoints again
to refresh actual queue positions, waiting times and dashboard statistics.

### Reconnection behavior

The connection indicator shows Live, Reconnecting or Offline. Reconnected
clients restore their authorized subscriptions and refresh data through REST.
Logout disconnects the socket. Preview mode does not create a real socket.

### Pending Phase 10 testing

Phase 10 should verify live join, cancel, call-next, complete and skip scenarios;
multiple staff synchronization; unauthorized subscriptions; reconnection; logout;
and that existing appointment and queue operations remain unaffected.

## Dependency audit notes

`npm audit` reports two moderate findings from `minimatch`, reached through the
direct development dependency `nodemon`. `npm audit --omit=dev` reports zero
production vulnerabilities.

These findings are limited to the development toolchain and do not require a
breaking nodemon upgrade for the running CampusQueue application. Do not run
`npm audit fix --force`; keep this assessment for a later dependency review.

## Technology Stack
- HTML, CSS, JavaScript
- Bootstrap
- Node.js and Express.js
- Supabase PostgreSQL
- Supabase Auth
- Socket.IO
- Chart.js

## Phase 9 – Admin Dashboard and Unified Portals

The public landing page is available at `/`. It links to:

- `/login.html?role=student`
- `/login.html?role=staff`
- `/login.html?role=admin`

Students can register through `/register.html`. Staff and admin accounts are
provisioned manually and promoted only through administrator-protected database
or API operations.

Admin features include overview statistics, student and staff management,
service management, appointment and queue monitoring, analytics and profile
information. Admin queue monitoring is read-only.

## Admin API endpoints

- `GET /api/admin/overview`
- `GET /api/admin/students`
- `GET /api/admin/staff`
- `GET /api/admin/staff/assignments`
- `GET /api/admin/services`
- `POST /api/admin/services`
- `PATCH /api/admin/services/:id`
- `POST /api/admin/staff/assignments`
- `DELETE /api/admin/staff/assignments`
- `PATCH /api/admin/staff/:id/role`
- `GET /api/admin/appointments`
- `GET /api/admin/queues`
- `GET /api/admin/analytics`

All endpoints require an authenticated profile whose database role is `admin`.

## Database migration order

Fresh installation:

1. `database/schema.sql`
2. `database/auth.sql`
3. `database/appointments.sql`
4. `database/queue.sql`
5. `database/security-hardening.sql`
6. `database/staff.sql`
7. `database/admin.sql`

Existing database:

1. Run `database/security-hardening.sql` if not already applied.
2. Run `database/staff.sql` if not already applied.
3. Run `database/admin.sql`.

Do not rerun `database/schema.sql` against an existing database.

## First admin account

Register or provision an existing user normally. Identify that account's
verified UUID in `auth.users` and update `profiles.role` manually:

```sql
UPDATE public.profiles
SET role = 'admin'
WHERE id = '00000000-0000-0000-0000-000000000000';
```

Do not hardcode credentials. This operation must be performed by an authorized
Supabase project administrator.

## Staff provisioning

Create a normal registered account, update only that account's profile role
from `student` to `staff`, and assign services:

```sql
UPDATE public.profiles
SET role = 'staff'
WHERE id = '11111111-1111-1111-1111-111111111111';

INSERT INTO public.staff_services (staff_id, service_id)
VALUES (
    '11111111-1111-1111-1111-111111111111',
    1
)
ON CONFLICT (staff_id, service_id) DO NOTHING;
```

Existing users can also be promoted through the protected admin API by a
confirmed administrator action.

## Phase 10 testing checklist

- Landing, login and registration navigation
- Incorrect portal role verification
- Direct dashboard access without a session
- Admin, staff and student Socket.IO subscriptions
- Student and staff role escalation rejection
- Admin service and staff assignment mutations
- Appointment and queue monitoring filters
- Chart rendering and filter updates
- Logout disconnect and landing-page redirect

### Phase 9 limitations

- The existing `profiles` table does not store email addresses, so admin student
  and staff displays show name and profile ID rather than email.
- Appointment slot administration is read-only in this phase; existing
  appointment booking and cancellation behavior remains unchanged.
- Admin queue monitoring is read-only; staff RPC operations remain the only
  queue mutation workflow.