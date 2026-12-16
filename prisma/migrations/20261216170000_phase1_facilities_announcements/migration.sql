CREATE EXTENSION IF NOT EXISTS btree_gist;

CREATE TYPE "BuildingKind" AS ENUM ('ACADEMIC', 'ADMIN', 'HOSTEL', 'SPORTS', 'OTHER');
CREATE TYPE "RoomKind" AS ENUM ('CLASSROOM', 'LAB', 'OFFICE', 'STORE', 'HALL', 'DORMITORY', 'OTHER');
CREATE TYPE "BookingStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED');
CREATE TYPE "AnnouncementStatus" AS ENUM ('DRAFT', 'SCHEDULED', 'PUBLISHED', 'RETRACTED');

CREATE TABLE buildings (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  code text NOT NULL UNIQUE,
  name text NOT NULL,
  kind "BuildingKind" NOT NULL,
  archived_at timestamptz(3),
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid,
  updated_by uuid
);

CREATE TABLE rooms (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  building_id uuid NOT NULL REFERENCES buildings (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  code text NOT NULL,
  name text NOT NULL,
  floor integer NOT NULL,
  kind "RoomKind" NOT NULL,
  capacity integer NOT NULL CHECK (capacity > 0),
  archived_at timestamptz(3),
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid,
  updated_by uuid
);
CREATE UNIQUE INDEX "rooms_building_id_code_key" ON rooms (building_id, code);

CREATE TABLE facility_bookings (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  room_id uuid NOT NULL REFERENCES rooms (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  purpose text NOT NULL,
  starts_at timestamptz(3) NOT NULL,
  ends_at timestamptz(3) NOT NULL,
  status "BookingStatus" NOT NULL DEFAULT 'PENDING',
  decided_by uuid REFERENCES users (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid,
  updated_by uuid,
  CONSTRAINT facility_bookings_range CHECK (ends_at > starts_at),
  -- C-24: no two approved bookings of one room overlap.
  CONSTRAINT facility_bookings_no_overlap
    EXCLUDE USING gist (room_id WITH =, tstzrange(starts_at, ends_at) WITH &&) WHERE (status = 'APPROVED')
);
CREATE INDEX "facility_bookings_room_id_starts_at_idx" ON facility_bookings (room_id, starts_at);

CREATE TABLE announcements (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  title text NOT NULL,
  body text NOT NULL,
  audience jsonb NOT NULL,
  status "AnnouncementStatus" NOT NULL DEFAULT 'DRAFT',
  publish_at timestamptz(3),
  requires_ack boolean NOT NULL DEFAULT false,
  urgent boolean NOT NULL DEFAULT false,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid,
  updated_by uuid
);
CREATE INDEX "announcements_status_idx" ON announcements (status);

SELECT add_actor_foreign_keys();
