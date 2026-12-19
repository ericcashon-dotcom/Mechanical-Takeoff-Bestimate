<!-- Source: Claude doc 'Piping takeoff software — build spec', revision 17, dated 2026-12-17, written with Eric Cashon (Best Mechanical).
     This is a verbatim copy for the build. The doc is the source of truth; do not edit this copy to change scope. -->
# Piping takeoff software — build spec

2026-12-17 · Eric


## What this is

A Windows desktop program for doing piping takeoff by hand on scanned drawings, producing a clean quantity list exported to a spreadsheet. The user does every click. The program does the geometry, the counting and the rollup.

It is a single-user tool for Eric Cashon at Best Mechanical, with the possibility of other estimators using it later.

**What v1 does**

- Loads scanned drawing sheets (PDF or image) into a project and lets the user add, keep and delete them singly or in batches
- Sets a drawing scale per sheet by calibrating off a known dimension
- Draws pipe runs by clicking: dashed preview, click to commit, angles snapped to 0°, 22.5°, 45° and 90° off the previous segment
- Counts footage from the drawn geometry and derives elbows from turns and tees from branches
- Places valves, risers, hangers and other items the user clicks in
- Carries size, material, schedule and joining method on every item
- Shows a running tally on screen while the takeoff is in progress
- Colour-codes and styles lines so systems can be told apart
- Lets the user select, move, re-size and delete anything already drawn
- Saves the project and reopens it exactly as left
- Exports the quantity list to Excel

**What v1 does not do**

- No auto-reading of drawings. No line detection, no symbol recognition, no OCR. This is deliberate and is not a phase-two item unless Eric decides otherwise.
- No pricing. The output is quantities only; Eric prices them in his own sheets.
- No labor hours. The WebLEM hours live in the existing takeoff sheet, and the export is built to feed it.
- No isometrics, no 3D, no model. Plan views only, with risers handled as a user-declared vertical.
- No multi-user, no cloud, no sharing. One machine, local files.


## Honest read on scope

Everything described here is buildable with no new technology. None of it is a research problem. But it is a lot of ordinary work, and three things below are bigger than they look.

**1. This is a mini-CAD program, not a form.** Before a single foot of pipe gets counted correctly, something has to handle: pan and zoom on a large scanned image, hit-testing a click against existing geometry, snapping, selection, drag-to-move, undo and redo, and redraw that stays smooth with a few thousand objects on screen. That layer is the real cost of v1. The piping knowledge is the easy part by comparison.

**2. The material catalog will eat more time than the drawing engine if it is built wrong.** A “reducing tee” is not one item. In a 4" copper line it is 4x4x3, 4x4x2, 4x4x1-1/2, and so on. If every combination is pre-loaded as a separate catalog record, the data entry alone runs into thousands of rows across eight material families and never finishes. The fix is in the data model: store a fitting as a *type plus its size references*, and let the quantity list print the description. That decision is in the data model section and it should be locked before anything is coded.

**3. A quiet bug in a takeoff tool costs real money.** If footage is 8% light on a bid and nobody notices, that is the margin. The tool has to earn trust before it is used alone, which means running a finished job through both this tool and the existing process and reconciling the two. That validation work is part of the project, not an afterthought.

**The question I’d want answered first.** Best Mechanical already owns Trimble AutoBid Mechanical with its pipe takeoff module. Building a replacement for software the company already licenses is a real investment of time, and the honest case for doing it has to be specific: what AutoBid will not do, or does too slowly, or charges per seat for. “I want my own” is a legitimate answer — owning the tool means it works the way Eric estimates and the data is his — but it should be said out loud before the work starts, because the answer shapes what gets built. If the real gap is something narrow, the narrow fix is cheaper and faster.

**What this costs after it is built.** There is no vendor. Every bug is Eric’s to get fixed, and a bug that shows up at 4pm on a bid day does not move the bid day. Budget for the tool to be maintained, not finished.

**What I’d cut from v1.** Build copper and carbon steel only, with their full joining methods and fittings. Add PVC, CPVC, stainless, cast iron and PEX once the engine is proven. The material families are a data problem, not an engineering one, so they are cheap to add later and expensive to carry while the core is still moving. Same for colour coding and line styles — genuinely useful, but neither one counts a foot of pipe.


## Application shell

A desktop icon on Windows launches the program into a full application window. No browser, no command line, no login.

**Window layout**

Four regions, all visible at once:

| Region | Contents |
|---|---|
| Left rail | Sheet list for the open project — thumbnails, sheet names, current sheet highlighted. Buttons to add, remove and reorder sheets. |
| Top toolbar | Active takeoff settings: material, schedule/type, size, joining method, system name, colour, line style. Tool buttons: draw pipe, place valve, place fitting, place riser, place hanger, select/edit, calibrate scale, pan. |
| Centre canvas | The drawing. Pan and zoom with mouse wheel and middle-drag. Takeoff geometry drawn over the scan. |
| Right panel | Running tally, grouped and collapsible. Toggles to the item list for the current sheet when the user wants to see individual entries. |

**Drawing library**

- Add sheets one at a time or as a batch — a multi-page PDF imports every page as a sheet, a folder of images imports all of them
- Each sheet keeps its own name, which defaults to the PDF page label or filename and is editable
- Delete a sheet. If it holds takeoff items, the program says how many and asks to confirm, because the items go with it
- Add more sheets to a project at any time, including after takeoff has started — addenda and re-issued sheets are normal
- Reorder sheets by dragging
- The source PDF or image is copied into the project folder on import, so the project does not break when the original is moved

**Projects**

- A project is one folder on disk, holding the imported sheet images and one project file with all the takeoff data
- New, Open, Save, Save As. Autosave every few minutes and on sheet change
- Recently opened projects on the start screen
- The project file is a readable format (JSON or SQLite), so a project can be inspected or recovered by hand if the program ever fails to open it

**Home screen**

The first thing on screen when the program opens. Never a blank window.

- Every project listed as a large button — project name, job number, date last opened, and a thumbnail of its first sheet
- Clicking one opens straight into the drawing, on the sheet it was left on
- A New Project button at the top
- Search and sort once the list is long enough to scroll — by name, by date, by job number
- Right-click a project to rename, duplicate, archive or delete
- Archive rather than delete by default. Bid work comes back, and a duplicated old project is often the fastest start on a rebid.

**The project screen**

Reachable at any time from inside a project, and holding everything that is not drawing:

- The sheet list, with the load, batch-load, reorder and delete controls
- The job defaults — riser spec, hanger spacing, DWV defaults, systems and their colours
- The quantity report, viewable on screen and exportable, with a button that opens the exported workbook in Excel without leaving the program
- Project info — name, job number, who is taking it off, notes


## Sheets and scale calibration

Every sheet carries its own scale, set by the user. Nothing is read off the drawing’s title block.

**Calibrating**

1. Pick the calibrate tool
2. Click two points on the drawing — a dimension string, a column grid line, a known wall
3. Type the real-world distance between them, in feet and inches
4. The program stores feet-per-pixel for that sheet and shows the resulting scale as a check, e.g. *1/8" = 1'-0" (approx)*

The user can recalibrate at any time. If a sheet is recalibrated after takeoff has started, every length on it rescales and the program says what changed before applying it.

**Why it has to work this way on scans**

A scan has no coordinate data in it — it is a picture. The printed scale on the sheet is also unreliable, because a set that was printed to a different paper size, or scanned slightly off, no longer matches its stated scale. Calibrating off a dimension the engineer actually wrote is the only way to get it right, and it is the same step every takeoff program makes you do.

**Guardrails worth building**

- An uncalibrated sheet cannot be drawn on. The draw tool is disabled with a message saying to calibrate first. This prevents the single worst failure mode: a whole sheet taken off at the wrong scale and nobody noticing.
- After calibrating, the program shows a reference length — draw a line and it reports its length live — so the user can sanity-check against a known dimension before starting
- Sheet rotation. Scans come in sideways. A rotate-90 button per sheet, applied to the image before calibration.


## Drawing engine

The user draws a run as a chain of segments. The program never guesses what is on the drawing — every fitting it counts is derived from geometry the user drew.

**Drawing a run**

1. Set size, material, schedule, joining method and system in the toolbar
2. First click sets the start point
3. The program shows a **dashed preview** from the last point to the cursor, with its live length and angle displayed next to it
4. Second click commits that segment — it becomes a **solid line** and its footage counts
5. The next segment starts from the point just committed, with the same dashed preview
6. Double-click, Enter or Esc ends the run

**Angle snapping**

The dashed preview snaps to the nearest allowed turn measured **off the previous segment**, not off the page. Allowed turns: 0° (straight), 22.5°, 45° and 90°, left or right.

This matters on scans. A scanned sheet sits a degree or two crooked, so a run that is square on the real building measures 88° or 91° on the image. Snapping off the previous segment means the whole run stays consistent with itself and every turn comes out as a clean fitting. The first segment of a run snaps to the page axes, with a modifier key to draw it free.

Holding a modifier key suspends snapping for a segment, for the genuinely odd angle. An unsnapped turn is counted as the nearest standard elbow and flagged in the item list so it can be reviewed.

**Fittings derived automatically**

| What the user does | What the program counts |
|---|---|
| Commits a segment | Pipe footage at the active size and material |
| Turns 90° between two segments | One 90° ell |
| Turns 45° | One 45° ell |
| Turns 22.5° | One 22.5° ell |
| Starts a run by clicking on an existing run | One tee on the existing line, branch at the new run’s size |
| Changes size mid-run | One reducing coupling, or a reducer, carrying both sizes |
| Ends a run with no fitting placed | Nothing, unless the user marks it — see below |

**Branching and snapping to existing geometry**

When the cursor comes within a few pixels of an existing run, the program highlights that run and snaps the click onto it. Starting a run from that point creates a tee: run size from the existing line, branch size from the active toolbar size. If the two differ it is a reducing tee and both sizes are recorded.

Clicking on an existing **endpoint** instead continues that run rather than branching.

On DWV materials — PVC DWV, CPVC DWV, cast iron — a branch is not automatically a tee. A pick window appears offering sanitary tee, wye plus 45, or combo, and it remembers the last choice so the common case is one click. Same for turns: short-turn or long-sweep 90, set per job with a per-instance override.

**Run ends**

A run end counts nothing by default. The user marks it with a one-click button: cap, plug, union, flange pair, connection to equipment, or continues-on-another-sheet. The last one is important — it stops a run that carries onto another sheet from quietly collecting a cap.


## Risers and vertical runs

A plan view cannot show a rise or a drop, so verticals are declared by the user. The riser tool is the way they get in.

**Placing a riser**

1. Set the size in the toolbar
2. Pick the riser tool and click on a line, an elbow, or a free point
3. A window pops up pre-filled with the riser spec and the size and length used last time
4. Click OK to take it as-is, or change the length, the size, or the accessories for this one riser
5. An **R** symbol is placed at that point on the drawing, labelled with its size

The default riser spec in Eric’s words: two riser clamps, 10 feet of pipe, and a valve. Every item in the assembly is placed at the riser’s size, so a 6" riser gets 6" clamps and a 6" valve, a 2" riser gets 2".

**The riser spec**

One editable spec per project, reached from a settings screen. It lists the accessories in the assembly, the quantity of each, and the default pipe length. Changing it updates **every riser on the drawing that has not been individually overridden**.

That last clause is the important one. A riser the user edited in the pop-up window keeps its own values and is not touched when the global spec changes. The item list marks overridden risers so they can be found. Without this, one 20-foot riser in a mechanical room gets silently flattened back to 10 feet the next time the spec is edited.

**Rise and drop without an assembly**

Not every vertical is a riser with clamps and a valve. A simpler control for plain vertical offsets: click a point, enter a height, and the program adds that footage plus two 90° ells. It places a small up or down arrow on the drawing rather than an R.

**Riser direction**

Each riser records up, down, or both. It does not change the count, but it makes the drawing readable later and it catches the case of the same riser taken off twice from two different sheets.


## Hangers

Hangers are added automatically from footage, at a spacing the user sets per size and material. They are not clicked in one at a time.

**How it works**

- A hanger spacing table lives in the project settings: a row per material and size, holding the maximum spacing in feet
- As a run is drawn, the program divides its length by the spacing for that size and material and adds that many hangers, rounded up
- Hangers for a run are recalculated whenever the run is edited or re-drawn
- The running tally shows them as their own line so the count can be eyeballed

**What the user controls**

- The spacing table itself, editable at any time, with a change applying to the whole project
- Hanger type per material — clevis, split ring, strut clamp, roller, or whatever the standard is for that line
- A toggle to turn automatic hangers off for a run, for the cases where they are not in Best Mechanical’s scope
- Manual placement, for the extra hanger at a piece of equipment or a change of direction

**A decision that needs Eric’s answer**

The spacing table has to be seeded with numbers. Those come from code and from how Best Mechanical actually hangs pipe — and the two are not always the same number. This spec does not invent them. The table ships empty, Eric fills it once, and it carries forward to every project.

The second question is whether hanger rod, beam clamps and strut should come along with each hanger as an assembly, the same way the riser works. That would make the hanger a small assembly with its own editable spec rather than a single count. Worth doing, but it can wait until hangers are counting correctly.


## Assemblies and job defaults

One pattern covers risers, hangers, flange joints and anything else where a single click should produce several items. Build it once and reuse it everywhere.

**The pattern**

- An **assembly** is a named list of items with quantities, where each item’s size is either the parent size or a fixed size
- The project holds one editable **spec** per assembly type
- Placing an assembly stamps a copy of the current spec onto that instance
- Editing the spec updates every instance that has not been overridden
- Editing one instance in its pop-up window marks it overridden and freezes it
- The item list shows which instances are overridden, so they can be found and reviewed

**Assemblies to build in**

| Assembly | Default contents | Triggered by |
|---|---|---|
| Riser | 2 riser clamps, 10 ft pipe, 1 valve | Riser tool click |
| Vertical offset | Height entered, 2 ells | Rise/drop click |
| Hanger | 1 hanger of the type set for that material | Automatically, by footage |
| Flanged joint | 2 flanges, 1 B&G set | Placing a flange pair |
| No-hub joint | 1 no-hub coupling per fitting end | Automatically on cast iron no-hub |
| Hub joint | 1 gasket per fitting end | Automatically on cast iron hub |

The flange and no-hub rows are worth having from the start. Every flanged joint takes one bolt-and-gasket set and every no-hub fitting end takes a coupling, which means the program can count them with no extra clicks and they stop getting missed.

**Job defaults**

Settings that apply to the whole project, editable at any time from one screen:

- Hanger spacing table, by size and material
- Riser spec
- DWV branch default — sanitary tee, wye plus 45, or combo
- DWV turn default — short turn or long sweep
- Default joining method per material, so switching to carbon steel 4" lands on Victaulic grooved rather than asking every time
- Colour and line style per system

**Templates**

Saving a set of job defaults as a named template, and starting a new project from it, is worth building once the defaults are stable. A plumbing job and a process piping job want different hanger spacing, different joining methods and different colours, and setting them up by hand every time gets old.


## Material catalog

Eight families. Each one carries its own schedules or types, size range, joining methods and fitting list. The toolbar filters down as the user picks: choose carbon steel, and only carbon steel’s schedules, sizes and joints are offered.


### Type L copper

The generic one — domestic cold water, domestic hot water, hot water return.

- **Sizes:** up to 4"
- **Joining methods:** 95/5 solder, Silfos, ProPress, threaded (rare, but keep it)
- **Fittings:** full-size tees, reducing tees, reducing couplings, couplings, caps, 90s, 45s, 22.5s, male iron pipe adapters (MIP), female iron pipe adapters (FIP)


### Carbon steel

- **Schedules:** 40, 80
- **Sizes:** up to 30"
- **Joining methods:** threaded (2" and down), socket weld (2" and down), MegaPress, Victaulic grooved (above 2"), butt weld (above 2") — welding by stick, TIG or MIG, recorded on the item because it changes the labor
- **Fittings:** tees, reducing tees, bell reducers, 90s, 45s, 22.5s — available in socket weld, butt weld and Victaulic grooved across the size range. Caps, unions.
- **Branch connections:** threadolets 1/2" to 2", weldolets above 2"
- **Nipples:** schedule 40 and schedule 80, lengths 2" through 6"
- **Flanges:** weld neck, slip-on — each flanged joint takes one bolt-and-gasket (B&G) set, counted automatically


### 304 and 316 stainless

Same structure as carbon steel, with its own schedules.

- **Grades:** 304, 316 — tracked separately, because the price is not close
- **Schedules:** 10, 40, 80
- **Joining methods and fittings:** as carbon steel


### PVC and CPVC

Two families, same structure. Each one splits into pressure and DWV, which mirror each other.

- **Schedules:** standard (40) and 80, both materials
- **Joining methods:** solvent weld (all sizes), threaded (2" and down)
- **Pressure fittings:** tees, reducing tees, 90s, 45s, 22.5s, couplings, reducing couplings, caps, unions, flanges, male and female adapters
- **DWV fittings:** sanitary tees, wyes, combos, long-sweep and short-turn 90s, 45s, 22.5s, closet flanges, cleanouts, trap adapters, reducing bushings

The DWV branch pick window and the short-turn/long-sweep default are in the drawing engine section. They matter here because the same click means a different fitting on DWV than on pressure pipe.


### Cast iron

Built out like PVC DWV, with its own fitting set.

- **Types:** hub, no-hub
- **Joint counting:** no-hub takes one coupling per fitting end, hub takes one gasket per fitting end — both counted automatically
- **Fittings:** sanitary tees, wyes, combos, long-sweep and short-turn 90s, 45s, 22.5s, closet bends, cleanouts, reducers


### Uponor

- **Joining method:** ProPEX expansion
- **Fittings:** its own expansion fitting set — tees, reducing tees, 90s, couplings, adapters, with expansion rings counted per joint


### PEX

- **Joining methods:** crimp rings, clamp rings
- **Fittings:** its own fitting set — tees, reducing tees, 90s, couplings, adapters, with the ring counted per joint


### How the catalog is structured

This is the decision flagged earlier. A fitting record is **a type, not a size combination**. One record says “reducing tee, carbon steel, butt weld”, and the instance on the drawing carries 4" x 4" x 2". The quantity list builds the description from the type plus the sizes.

The alternative — pre-loading every size combination as its own record — means thousands of rows to type in, before anything can be drawn, across eight families. It is the fastest way to kill this project.

The catalog ships as a data file the program reads at startup, not as code. Adding a fitting type, a size or a joining method should be an edit to that file, not a code change.


## Valves

Valves are their own category, not nested under each material. A valve is picked from one list, dropped on a line, and takes its size and end connection from that line.

**The list**

| Valve | Notes |
|---|---|
| Ball valve — brass |  |
| Ball valve — carbon steel |  |
| Ball valve — stainless |  |
| Butterfly — wafer |  |
| Butterfly — lug |  |
| Balancing valve |  |
| Check valve | Swing or spring, recorded on the item |
| Triple duty valve |  |
| Gate valve |  |
| Globe valve |  |
| Pressure reducing valve |  |
| Relief valve |  |
| Plug valve |  |
| Backflow preventer | Type recorded — RPZ, double check |

Strainers and suction diffusers are not valves but are counted the same way, so they belong in this list too.

**End connections**

Each valve carries its own end connection, because a 2" ball valve sweat, threaded, press and grooved are four different prices. The default is **inherited from the line it is dropped on** — a ball valve on ProPress copper comes out as a press-end ball valve with no extra clicks. The pop-up lets it be changed for the one that is different.

**Placing a valve**

- Pick the valve from the list, click a point on a run — it snaps onto the line
- Size and end connection come from that line, shown in the pop-up for confirmation
- A symbol is placed on the drawing at that point
- A valve on a flanged connection also brings its flanges and B&G sets, per the flanged joint assembly

**Worth adding later**

Valve tagging — recording a valve’s tag or mark number from the drawing. Not needed to produce a quantity count, but useful when the takeoff gets compared against a valve schedule.


## Display and editing

**Colour and line style**

Every item carries a colour and a line style, set by the system it belongs to. Domestic cold water blue, hot water red, waste green — whatever Eric sets, saved as a job default and reusable as a template.

- Colour picker per system
- Line styles: solid, dashed, dotted, dash-dot
- Line weight: thin, medium, thick
- Both are display only. They do not affect the count.
- A legend panel listing every system on the project, its colour and style, and its current footage
- Visibility toggle per system, so one system can be isolated while another is drawn over the top of it

**Selecting**

- Click an item to select it. Shift-click to add. Drag a box to select everything inside it.
- Filter the selection by system, size or material, so “select all 2” copper on this sheet” is one action
- A selected item shows its full properties in the right panel

**Editing**

- Drag a vertex to move it. The segments either side re-measure and their elbows re-derive from the new angles.
- Drag a whole segment or a whole run
- Insert a vertex into an existing segment, splitting it into two
- Delete a vertex, joining the two segments either side
- Delete a segment, a run, or a selection
- Change any property of a selection in one action — pick three runs and change them all from 2" to 2-1/2", or from threaded to grooved
- Everything derived — elbows, tees, hangers, assembly contents — recalculates on any edit. Nothing is a stored number that drifts away from the geometry it came from.

**Undo**

Unlimited undo and redo within a session, Ctrl+Z and Ctrl+Y. This is not optional. The first time a careless drag silently rewrites a 400-foot run with no way back, the tool stops getting used.

**Keyboard shortcuts**

Standard Windows shortcuts throughout, not a custom scheme. Ctrl+Z undo, Ctrl+Y redo, Ctrl+C copy, Ctrl+X cut, Ctrl+V paste, Ctrl+A select all, Ctrl+S save, Delete to remove a selection, Esc to cancel whatever is in progress. Arrow keys nudge a selection one pixel, Shift+arrow nudges further.

**Copying an area of the drawing**

For layouts that repeat — identical toilet rooms, a bay that repeats down a building, a floor that stacks.

1. Pick the box tool and drag a rectangle around the area to copy. The box stays on screen.
2. Ctrl+C copies every takeoff item inside the box. The scan underneath is not copied — only the takeoff.
3. Drag the box to the new location, on the same sheet or a different one
4. Ctrl+V pastes the copied items at the box’s new position, keeping their sizes, materials, systems and their geometry relative to each other

Paste as many times as needed. A bay that repeats eight times is one takeoff and seven pastes.

Two behaviours to decide and then hold to:

- **Partial items.** Default to copying only what is fully inside the box, with a modifier key to include anything the box touches. Copying half a run otherwise leaves a dangling end that quietly counts.
- **Pasted items do not auto-connect.** If a pasted run should tee into an existing main, that tee gets clicked in afterwards. A paste that silently connected itself would invent tees nobody drew.

**Measuring without counting**

A plain measure tool that reports a distance without creating an item. Used constantly for checking the scale and for spot questions, and surprisingly annoying to be without.


## Running tally and export

**On screen**

The right panel shows the tally live, updating with every click. Grouped by system, then material, then size, and collapsible at each level. A toggle switches between the current sheet and the whole project.

Each line shows the item, its size, and its quantity with units — feet for pipe, each for everything else. Clicking a line highlights every matching item on the drawing, which is the fastest way to find out why a count looks wrong.

**Excel export**

One workbook, three sheets. Simple and flat, because this is feeding Eric’s pricing, not replacing it.

| Sheet | Contents |
|---|---|
| Summary | One row per unique combination of system, material, schedule, size, joining method, item type. Quantity and unit. This is the sheet that gets priced. |
| Detail | One row per item on the drawing, with its sheet name and its ID. Used to audit a number on the summary back to the drawing. |
| Project info | Project name, date, who took it off, the sheet list, each sheet’s scale, and the job defaults in force — riser spec, hanger spacing, DWV defaults. |

Columns on the Summary sheet, left to right: System, Material, Schedule/Type, Size, Second size, Joining method, Item type, Description, Quantity, Unit.

**Second size** is for reducing fittings. A reducing tee writes 4" in Size and 2" in Second size, and the Description column builds the readable string from the parts.

**Fitting the existing takeoff sheet**

The export should land in the same shape as the quantity side of the takeoff sheet Eric already uses, so the quantities paste straight into it and the WebLEM hours and material pricing do the rest. That means the column order and the size and material wording have to match what that sheet expects. Worth comparing against a real one before the export format is finalised, rather than inventing a format and converting later.

**Export behaviour**

- Export the whole project, or only selected sheets, or only selected systems
- The file is written where the user chooses, defaulting to the project folder
- Re-exporting overwrites nothing silently — the filename gets the date and time


## How the data is stored

One rule runs through the whole model: **geometry is the source of truth, counts are derived**. Elbows, tees, hangers and assembly contents are never stored as numbers. They are recalculated from the drawn geometry whenever anything changes. A stored count drifts away from the drawing the first time something is edited, and then nobody can tell which one is right.

**The objects**

| Object | Holds |
|---|---|
| Project | Name, job number, the sheet list, the job defaults, the catalog version |
| Sheet | Source image file, display name, rotation, scale (feet per pixel), calibration points |
| System | Name, colour, line style, line weight |
| Run | System, material, schedule, size, joining method, and an ordered list of vertices in sheet coordinates |
| Vertex | X and Y in sheet coordinates, plus an optional connection to another run |
| Item | A placed thing — valve, riser, fitting, equipment connection: type, position, size, end connection, overridden assembly contents if any |
| Assembly spec | Name, and a list of contents with quantities and size rules |
| Catalog | Materials, schedules, sizes, joining methods, fitting types — read from a data file, never written by the program |

**Derived at calculation time, not stored**

- Segment lengths, from vertex coordinates and the sheet scale
- Elbows, from the angle between consecutive segments
- Tees, from a run whose first vertex connects to another run
- Reducers, from a size change along a run
- Hangers, from length divided by the spacing table
- Assembly contents, from the assembly spec and the instance’s size — unless that instance is overridden
- No-hub couplings and flange B&G sets, from the fitting ends they attach to

**Coordinates**

Everything is stored in sheet pixel coordinates, converted to feet only at calculation time. This is what makes recalibration work: change one number on the sheet and every length on it is correct again, with no geometry touched.

**Catalog versioning**

The project records which version of the catalog it was built against. When the catalog changes and an old project is opened, the program warns rather than silently re-interpreting items whose type no longer exists.

**Platform**

No recommendation here — this is a question for Claude Code. What matters is that it runs natively on Windows from a desktop icon, handles large scanned images without lagging, reads multi-page PDFs, and writes xlsx. Eric’s machine has Python 3.15 on it, which may or may not be the right starting point.


## Build order

Five phases. Each one ends with something that runs and can be judged. Nothing in a later phase is started until the phase before it works on a real sheet.

**Phase 1 — The canvas**

Load a scanned sheet, pan, zoom, calibrate the scale, draw a line, see its length. No materials, no catalog, no export. Just prove that a run drawn on a real scanned sheet measures the right length.

This is the phase most likely to take longer than expected, and the one where it is worth being patient. Everything else sits on it.

**Phase 2 — Pipe with properties**

Add the toolbar, the catalog for copper and carbon steel only, angle snapping, multi-segment runs, automatic elbows, branch tees, project save and reopen. The running tally appears on screen. Still no export.

**Phase 3 — Everything that gets counted**

Valves, risers with the assembly pattern, hangers with the spacing table, run-end treatments, flange and B&G counting. The assembly override window.

**Phase 4 — Output and edit**

Excel export in the format the existing takeoff sheet expects. Full editing: select, move, change properties in bulk, delete, undo. Colour coding and line styles.

At the end of Phase 4 the tool is usable. Everything after this is widening it.

**Phase 5 — The rest of the catalog**

PVC and CPVC in pressure and DWV, 304 and 316 stainless, cast iron hub and no-hub, Uponor, PEX. The DWV branch pick window and the short-turn/long-sweep handling. Job templates.

**The validation step, before it is trusted alone**

Take a job that is already finished and whose real quantities are known. Take it off in this tool. Reconcile the two line by line. Anything that does not match is either a bug or a misunderstanding of how Eric counts, and both need fixing before the tool is used on a live bid.

This is the step that gets skipped, and it is the one that decides whether the thing is worth having.

**Working with Claude Code**

Two practical notes. First, Eric is not comfortable hand-editing Python, so Claude Code should be giving him complete files to save, not line edits. Second, each phase should land as a working program he can click and try, not a pile of modules that only run together at the end.


## Open decisions

Nine answers needed. The first three change what gets built; the rest can be settled during Phase 1.

1. **What does AutoBid not do?** Best Mechanical already licenses Trimble AutoBid Mechanical with a pipe takeoff module. The specific gap this tool fills — speed, cost per seat, data ownership, a workflow AutoBid will not bend to — shapes what gets built and whether the full five phases are worth it.
2. **Who else uses it?** Built for one person, it can be rough in places. Built for Glenn, Landon and future estimators, it needs installers, a shared catalog and a way to stop two people’s job defaults diverging. That is a different project.
3. **Is the Excel export feeding the existing takeoff sheet, or standing alone?** If it feeds the sheet, the export format should be built backwards from that sheet’s columns before anything is coded.
4. **Hanger spacing numbers.** The table has to be seeded with Best Mechanical’s actual spacing by size and material.
5. **Are hangers an assembly?** One count per hanger, or hanger plus rod plus beam clamp plus strut as an assembly with its own spec?
6. **Insulation.** It is not in this spec at all. If insulation footage comes out of the same takeoff, it needs to be in the model from the start, because bolting it on later means touching every run.
7. **Equipment.** Pumps, water heaters, fixtures, air handlers — counted here, or taken off separately? Fixtures in particular drive a lot of plumbing scope.
8. **Sleeves, penetrations, core drilling.** Same question. They are clicked-in counts and would fit easily, but they are not in this spec.
9. **Does the drawing markup need to print?** A marked-up PDF showing what was taken off, for a reviewer or for a file copy, is a real piece of work and is not in the five phases above.

---

Ideas for a later version are kept separately in `docs/V2.md`. They are not part of this spec.

Things the owner has added to version 1 since this spec was written are listed in `docs/V1-ADDITIONS.md`.
