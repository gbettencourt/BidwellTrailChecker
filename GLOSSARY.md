# Glossary

The shared language for this codebase. Implementation details do not belong
here; if a term needs explaining with file names, it is not a glossary term.

**Current status** — what the site asserts right now about the Upper Bidwell
Park trails: Open, Closed, or Unknown, since when, from what source, whether
an override is forcing it, and when the City page was last checked
successfully. One module owns it; everything else reads it. Avoid: "last
status", "checker status".

**Trail status** — a single Open/Closed value, as reported by the City page
or asserted by an override. The Current status carries one of these (or
Unknown); a Trail status on its own says nothing about since or source.

**Override** — a manual assertion that the trails are open or closed,
regardless of what the City page says. Asserting notifies subscribers even
when the asserted status is already current; it does not reset when the
status began. Returning to Auto checks the City page immediately. Avoid:
"pin", "force mode" (the admin buttons say Force, the concept is an
assertion).

**Status history** — the recorded sequence of status changes, oldest first,
each with when it began and whether it came from the City page (auto), an
override (manual), or the pre-checker email era (email). The Current status
is derived from it; the reopening estimate calibrates against it.

**Check** — one successful read of the City trail page. A failed check
changes nothing: the Current status stands, and "last checked" only moves
on a successful check, never on an override.

**Subscriber** — someone who signed up for alerts. A status change notifies
every subscriber exactly once, after the new Current status is already
published, so the alert link never shows the old status.

**Notification** — a message telling a subscriber or the admin something
happened: a status change, a welcome, a signup, a trail report. One
module delivers all of them.

**Reopening estimate** — the drying model's vague window for when
closed trails reopen ("Tomorrow", "Next week"), never an exact date:
the model errs on staying closed rather than giving false hope, and
the City decides. Dates are Chico calendar dates.

**Trail catalogue** — every trail fact the map shows, prepared once
from the trail data and elevations: groups, distances, difficulty,
elevation, and the label/popup/list text. The map renders the
catalogue; it does not compute trail facts.
