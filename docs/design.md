# Look and feel

Who it is for: a scorer with a pile of paper at a laptop, a judge with a phone in the sun, an organiser who has to trust it. It should read like a well-made professional tool: compact, calm, obvious hierarchy.

## Colour

Light purple is the brand: the bar, main buttons and whatever is chosen. It is too light to read on white, so words, links and lines use a darker shade of it, and words on it are nearly black. Everything else is neutral, with a slight purple cast. Green, amber and red mean good, look out and wrong, and are never decoration.

| Token | Use |
| --- | --- |
| `--brand` `#cc99ff` | Fills: primary buttons, chosen marks. Never words or thin lines on white |
| `--brand-ink` `#6a2c9e` | The same purple for words, links, icons, outlines and focus. In the dark theme it is `#cc99ff` itself |
| `--bar-bg`, `--bar-ink`, `--bar-soft` | App bar, start pages, homepage bands |
| `--brand-soft` | Tinted backgrounds for selected rows and quiet highlights |
| `--ink`, `--soft` | Text, secondary text |
| `--ground`, `--surface`, `--raised`, `--line` | Page, panels, table heads, borders |
| `--good`, `--warn`, `--bad` and `-bg` | Status |

`--accent` and `--accent-ink` are the same as the brand. A competition's own colour (`settings.accent`) is only a small mark of identity: a stripe or dot in the bar, the public results header, prize-giving. It never recolours the controls, so the app looks the same everywhere.

### Sections

Each section (Bases, STAs, Campsite) has a colour and an icon, chosen under Set up or given in turn. Both show wherever the section does: lists, the progress table, mark sheets, trophies, published results and prize-giving. There are twelve colours, each with a light and a dark version that reads at 4.5:1 on a panel, and well enough for an icon on its own tint, so people pick from those and not from every colour there is. `toned(section)` sets `--tone` for whatever is inside, and `SectionMark` is the sign. Paper stays black and white, like the old Access reports.

Both light and dark themes, following the device. Text at least 4.5:1.

We are not the World Scout Movement: no fleur-de-lis or other Scout emblems.

## Icons

From Lucide, listed by meaning in `icons.tsx`. One meaning, one icon, everywhere. An icon stands beside its word, never instead of it, except for controls everybody knows (close, move up, remove), which have a label for screen readers and on hover.

## One thing at a time

Somebody new should see what they need now, and find the rest.

- What is optional or not in use shows as one line that says so (`Fold`). It opens by itself when something is wrong.
- Settings most people leave alone are behind `MoreOptions`, which starts open when one of them is used.
- Things done once in a while are in a `Menu`.
- Pages with nothing to show yet are not in the navigation.
- Nothing is ever only reachable by knowing about it: each of these says in words what is inside.

## On a phone

It should feel like an app, not like a website made narrow.

- Below 40rem the navigation is a row of tabs at the bottom, inside a competition (`comp.tsx`) and outside it (`SiteBar`). Both are the same `.nav`, which is part of the bar on wider screens.
- A mark sheet has no tabs: the marks need the room, and nothing should stand beside Hand in.
- The bar at the top is one line: where you are, the way back, and whether marks are sent.
- The start page says how far each competition is, from what is stored on the device.

## Type

One sans family for words, tabular figures for every number that lines up. Few sizes, clear steps: page title, section title, body, secondary. Weight and spacing carry hierarchy before size does.

Team numbers stay black-on-white boards: it is how the rafts carry them, and it makes them findable anywhere.

## Density

Compact on a computer: 32 to 36 px controls, tight tables, 12 to 16 px between groups. **On touch screens (`pointer: coarse`) every target stays at least 44 px** and mark keys 48 px: judges have wet, cold hands.
