# Current status has one owner; a change found after downtime notifies

Current status used to be split across the checker's in-memory `lastStatus`
(with a `'NULL'` sentinel), the last event in `history.json`, and
`trailOverride.json`, with each caller reconciling the pieces by hand.
Restarting with an override set left the site reporting Unknown, and the
automatic and manual paths recorded, published, and notified in different
orders.

One module (`current-status.ts`) now owns the Current status and the status
history behind it: it loads override > history > explicit Unknown at
startup, is the only writer of both files, and runs every transition
through one serialized record → publish → notify sequence, with delivery
injected from outside. Fetching, delivery, and check-health alerting stay
in the checker.

Two consequences are deliberate. A status flip discovered on the first
check after downtime notifies subscribers — a reopening while the Pi was
down is exactly what they signed up for — while learning the status for
the first time does not. And because the module loads the files once,
hand-editing `history.json` or `trailOverride.json` on the Pi needs a
service restart to take effect.
