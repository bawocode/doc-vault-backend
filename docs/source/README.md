# Source artifacts

These are the primary sources of truth for DocVault. Every requirement in `docs/requirements.md` cites one of them.

| Short ref | File | What it is |
|---|---|---|
| **ARCH** | `architecture-ux-design.pdf` (13 pp, 2 Oct 2026, Bawo Nelson) | Problem, goals, system architecture, ingestion pipeline, search algorithm, Ask/Research, data model, mobile UX, offline/security/perf, stack, roadmap |
| **ARCH-txt** | `architecture-ux-design.extracted.txt` | Text extraction of ARCH (diagrams on pp. 2 and 8 are images, not in the text) |
| **DS / SCR / HO** | `product-design.extracted.txt` | Text extraction of the 55-page Product Design export. Pages 1–5 = design system (**DS-1…DS-5**), 6–50 = screens and prototypes (**SCR-p6…SCR-p50**), 51–55 = handoff (**HO-1…HO-5**: screen map, UX guide, dev spec + tokens, acceptance checklist, assumptions/open decisions) |
| **BRIEF** | `design-brief.json` | The brief the product design was produced from (constraints, do-not-change list, usability targets) |

Not copied, because of size: the originals in `~/Downloads/`
- `DocVault — Product Design.html` (8 MB, a self-unpacking bundle with clickable prototypes P1–P6)
- `DocVault — Product Design.pdf` (29 MB, a print export of the same canvas)

Open the HTML in a browser when you need the visuals or prototypes. If you want them under version control, add them with Git LFS.

Reference style used in docs: `ARCH p.5`, `HO-3`, `SCR-p31`, `DS-4`.
