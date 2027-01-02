# Foundations

The scales every component is built from. Each page opens on its rules, with what holds each one (see
[`../standard.md`](../standard.md) for the tags). Start with [`surfaces.md`](surfaces.md): it says
which layer a thing belongs to, and the rest follows from that.

| Page | Holds | `§` |
| --- | --- | --- |
| [`surfaces.md`](surfaces.md) | Glass and content, the budget, the browsers' rules, the solid fallback, grounds, groups, lines, radius | §2, §9 |
| [`colour.md`](colour.md) | One mode, the three inks, the three jobs of blue, status, fills and tints, edges, charts | §1, §3 |
| [`type.md`](type.md) | The scale on a desk and a phone, the faces, code and names, figures | §8 |
| [`states.md`](states.md) | Selected, hover, focus and pressed, a row's actions | §6 |
| [`motion.md`](motion.md) | What may move, curves and lengths, reduced motion, the pause | §11 |
| [`layout-phone.md`](layout-phone.md) | The phone, its tab bar, breakpoints, container queries, layers, control sizes | |
| [`spacing.md`](spacing.md) | Spacing roles | |
| [`words.md`](words.md) | One vocabulary per idea, no descriptions under titles, a verb is a word | §4, §5, §13 |
| [`tokens.md`](tokens.md) | Every token family in `globals.css` and what it is for | |

[`tokens.md`](tokens.md) is printed from the stylesheet and checked against it, so it is the reference
for a value. The material's own values are in `app/glass.css`. Where a rule here and the stylesheet
differ, the stylesheet is the bug.
