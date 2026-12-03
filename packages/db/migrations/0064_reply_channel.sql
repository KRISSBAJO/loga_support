-- Reply by: email or WhatsApp.
--
-- A customer who has both an email address and a WhatsApp number can be
-- answered on either. By default a request is answered where it came from
-- (WhatsApp for a request that came by WhatsApp, email otherwise); someone on
-- the team can choose the other for a request, and later replies follow it.

ALTER TABLE tickets ADD COLUMN reply_by text CHECK (reply_by IN ('email', 'whatsapp'));
