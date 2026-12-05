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

Open the Supabase SQL Editor and run:

```sql
database/staff.sql
```

This migration adds staff RLS policies and secure staff queue RPC functions. It does not recreate existing tables or delete existing data.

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

## Technology Stack
- HTML, CSS, JavaScript
- Bootstrap
- Node.js and Express.js
- Supabase PostgreSQL
- Supabase Auth
- Socket.IO
- Chart.js