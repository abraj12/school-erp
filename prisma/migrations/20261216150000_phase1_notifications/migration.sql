CREATE TYPE "NotificationChannel" AS ENUM ('IN_APP', 'PUSH', 'EMAIL', 'SMS', 'WHATSAPP');
CREATE TYPE "DeliveryStatus" AS ENUM ('QUEUED', 'SENT', 'DELIVERED', 'FAILED', 'SUPPRESSED');
CREATE TYPE "SuppressionReason" AS ENUM ('BOUNCE', 'COMPLAINT', 'OPT_OUT', 'INVALID');

CREATE TABLE notifications (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  event_key text NOT NULL,
  recipient_user_id uuid REFERENCES users (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  recipient_person_id uuid NOT NULL REFERENCES persons (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  data jsonb NOT NULL,
  dedupe_key text NOT NULL UNIQUE,
  read_at timestamptz(3),
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3) NOT NULL DEFAULT now()
);
CREATE INDEX "notifications_recipient_person_id_created_at_idx" ON notifications (recipient_person_id, created_at);
CREATE INDEX "notifications_recipient_user_id_idx" ON notifications (recipient_user_id);

CREATE TABLE notification_deliveries (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  notification_id uuid NOT NULL REFERENCES notifications (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  channel "NotificationChannel" NOT NULL,
  status "DeliveryStatus" NOT NULL DEFAULT 'QUEUED',
  provider_message_id text,
  error text,
  cost_paise integer,
  attempts integer NOT NULL DEFAULT 0,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3) NOT NULL DEFAULT now()
);
CREATE INDEX "notification_deliveries_notification_id_idx" ON notification_deliveries (notification_id);
CREATE INDEX "notification_deliveries_status_idx" ON notification_deliveries (status);

CREATE TABLE contact_suppressions (
  channel "NotificationChannel" NOT NULL,
  destination_hash text NOT NULL,
  reason "SuppressionReason" NOT NULL,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  PRIMARY KEY (channel, destination_hash)
);
