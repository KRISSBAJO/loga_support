-- Release 3: the embeddable widget. The help center shown inside another
-- site's page cannot rely on a cookie there, so its session is carried in a
-- header by the page itself. The session remembers that it is an embedded one:
-- it is shorter-lived, and what the customer writes is recorded as coming
-- through the widget.
ALTER TABLE portal_sessions ADD COLUMN embedded boolean NOT NULL DEFAULT false;
