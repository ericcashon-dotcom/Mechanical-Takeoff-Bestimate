# Additions to version 1

Things the owner has added to version 1 that are not in `docs/SPEC.md`. They
are part of version 1 and are built in the phase named here. The spec copy in
this repository is not edited; this list sits beside it.

## 1. Snap to the ends and centres of lines on the drawing

*Added 2026-12-19 by the owner (moved from the Version 2 list).*

**What it does.** While drawing, a click near the end of a line on the drawing,
or near the centre of a line, lands exactly on that end or centre.

**Where it goes: Phase 2, after the spec's own snapping.** Phase 2 of the spec
brings angle snapping (0°, 22.5°, 45°, 90° off the previous segment) and
snapping onto runs already drawn. Snapping to the drawing's lines uses the
same snap step, so it is built right after those, still in Phase 2. It does
not hold up Phase 1.

**How, in two steps (Claude's plan, to confirm with the owner):**

1. **PDFs exported from CAD first.** Those hold real lines, so their ends and
   centres can be read from the file exactly. Today every page is turned into
   a picture, so the PDF has to be read a second way for its lines; that is an
   addition to the locked architecture (section 8) and is written there before
   it is built.
2. **Scanned sheets second, and only after a trial on the owner's real scans.**
   A scan is a picture, so line ends have to be found in the pixels. That is
   the hard part (the same problem as the auto-trace idea on the Version 2
   list), and how well it works is unknown until it is tried. If the trial
   shows it is not reliable, the owner decides whether scans keep it.

**Rule it must keep:** a snap only moves the click; the stored point is still
the point the program shows, and every length is still computed from the
stored geometry (rule 1 in `CLAUDE.md`). A snap that is wrong must be easy to
see and to undo.
