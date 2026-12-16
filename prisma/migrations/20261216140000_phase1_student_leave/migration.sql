CREATE TYPE "StudentLeaveStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED');

CREATE TABLE student_leave_requests (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  student_id uuid NOT NULL REFERENCES students (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  from_date date NOT NULL,
  to_date date NOT NULL,
  reason text NOT NULL,
  status "StudentLeaveStatus" NOT NULL DEFAULT 'PENDING',
  decided_by uuid REFERENCES users (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid,
  updated_by uuid,
  CONSTRAINT student_leave_requests_range CHECK (to_date >= from_date)
);
CREATE INDEX "student_leave_requests_student_id_status_idx" ON student_leave_requests (student_id, status);

SELECT add_actor_foreign_keys();
