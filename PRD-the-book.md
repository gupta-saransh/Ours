# PRD: The Book

| | |
|---|---|
| **Status** | Draft for review. Nothing here is built. |
| **Date** | 7 September 2026 |
| **Scope** | Ribbon's progression system, Home hierarchy, Timeline presentation, occasion moments |
| **Decision needed by** | Before native launch (items P0/P1); The Book itself can follow launch |

---

## 1. Summary

Ribbon has roughly twenty working features and no point of view about which of them matters. The result is an app that is functionally complete and emotionally flat: opening it asks nothing and gives nothing back, and using it heavily is indistinguishable from barely using it.

This document proposes **The Book**: a single, permanent, browsable record of the relationship that doubles as the app's progression system. It replaces the existing "winding path" rather than joining it. Alongside it are four smaller corrections to Home, Timeline and occasion moments that address the same root cause.

The central design claim: **the thing a couple works at and the thing they get to keep should be the same object.** Points measure invisibly and are forgettable. A book fills visibly and is worth returning to.

---

## 2. Current state

Verified against the production database on 7 September 2026. Counts only, no content read.

| Metric | Value |
|---|---|
| People | 16 |
| Spaces with members | 10 |
| Paired spaces | 6 |
| Weeks of history (oldest memory) | 8 |
| Memories (photos and moments) | 85 |
| Love notes | 29 |
| Chat messages (non-secret) | 723 |
| Chat messages ever hearted or reacted to | 22 |
| Daily prompt answers | 278 |
| **Dates logged with a reflection** | **1** |
| Milestones | 22 |
| Weekly reflections saved | 8 |

Three things stand out and they shape everything below.

**Chat is 63% of all content and 97% of it is unmarked.** Any feature that collates "what we said" naively will produce a document that is almost entirely chat noise.

**The date reflection flow is effectively unused.** One logged date across the entire product's life. Whatever The Book does, it cannot lean on date reflections as a content source, and the flow itself deserves separate examination.

**Content velocity is low.** Roughly 14 memories per paired couple across 8 weeks, under two per week. This directly changes the recommendation in §5.2.

---

## 3. Problems

### P1. The app has no editorial hierarchy

**Evidence.** Home renders up to twelve stacked sections, each `<FadeIn><Section label><Card>`: hero, countdown, invite, prompt, This-or-That, path, to-dos, weekly recap, upcoming date, milestones, pinned note, resurfaced memory. Staggered fade delays run 20 through 280, so every load plays a cascade that draws attention to the fact that Home is a list.

**Why it matters.** This is the specific quality the founder describes as "vibe coded," and it is not a visual problem. Everything was added; nothing was ever demoted or deleted. For contrast, the quality reviewers single out in Paired is that its home screen is focused on one achievable goal. Card-UI guidance is consistent that presenting many equally prominent actions degrades scanning and decision-making.

**Cost of not fixing.** It is the first thing a new user sees, and native launch is imminent.

### P2. Progression is invisible, so effort is unrewarded

**Evidence.** The winding path accrues points silently from actions users would take anyway (`POINTS` in `api/_routes/home.ts`). By deliberate design rule, no number is ever shown. There is no goal, no near-term target, and no state a user can lose.

**Why it matters.** Founder's words: "they use it, they don't, all the same, there is no indication." The research is consistent that streaks work through **loss aversion** rather than reward anticipation, and that motivation tracks a **visible, named, near** next target. The path has neither. Narrative and completion sustain engagement where points and badges do not.

**Note on the design rule.** "No numbers as scores" and "something to work toward" are compatible. "No feedback" and "something to work toward" are not. The rule as written already permits real counts of real things; only invented scores are banned.

### P3. There is no payoff, only notification

**Evidence.** `showHearts()` and `showConfetti()` are the same engine with different particles. A milestone therefore feels identical to a nudge.

**Why it matters.** Nothing in the app is scarce, so nothing is an occasion. Founder: "that oomph is missing."

### P4. The Timeline reads as decorated rather than designed

**Evidence.**

| Tell | Location |
|---|---|
| Note cards randomly rotated by a hash of their id | `app/(tabs)/timeline.tsx:458` |
| Photos cropped to `aspectRatio: 16/10` inside a padded, bordered card | `styles.photo` |
| Five equally weighted actions per note, no primary | note card footer |
| Decorative glyph rows, e.g. literal `✦ ♥ ✦` | Home countdown card |

**Why it matters.** The tilt in particular is decoration applied to user content. No mainstream feed does this. Photos being letterboxed inside stationery means the photo is treated as card ornament rather than as the content, which is the inverse of how LinkedIn, Facebook and Instagram treat images.

### P5. Home's most emotional asset is buried, and its link is broken

**Evidence.** The resurfaced memory ("On this day") renders last, at fade delay 280, below the pinned note. Tapping it calls `router.push('/timeline')` with no id, and `timeline.tsx` has no parameter for opening a specific memory.

**Why it matters.** This is the single highest-emotion surface Home already has. Day One's equivalent is the feature reviewers describe as "deeply satisfying." It is currently both demoted and broken. This is also an instance of a wider class, **dead-end taps**, where a card lands the user on a list rather than the thing they tapped.

---

## 4. Goals and non-goals

### Goals

1. Give couples one thing they visibly build and can return to.
2. Make consistency legible without inventing a score.
3. Make real occasions feel materially different from routine use.
4. Reduce Home and Timeline to something that looks authored.

### Non-goals

1. **No leaderboards, no competition between partners, no comparison to other couples.** Out of keeping with the product.
2. **No purchasable streak freezes or any monetised mechanic.** Ribbon has no billing by design.
3. **No custom illustration work in this scope.** Explicitly deferred by the founder. Anything proposed here must look right built from type, layout and existing photography.
4. **Not a rewrite of Timeline's data model.** Presentation changes only.
5. **No new database of curated "content."** Everything The Book shows is content the couple already made.

---

## 5. Proposed solution: The Book

### 5.1 The core decision

**The Book never breaks. Consistency is a property of its pages, not a life that can be lost.**

A streak punishes and a keepsake comforts. If the keepsake *is* the streak, then a hard month means "you broke your book," and the artifact becomes a record of failure. In a language app a broken streak costs a lesson; in a relationship app the message is "you two failed," which is materially worse and is the documented reason people abandon streak-based products.

Therefore:

- The Book always grows. Every period gets a spread whether or not it was filled.
- A filled period shows the couple's things.
- An empty period is **quiet, not failed**: blank paper and the dates. Honest, faintly poignant, never punitive. This register also fits the existing "aged love letters" direction better than a broken-flame graphic would.
- The visible count is periods in a row that have something on them. A real count of real things, which the existing design rule already permits.
- **Never miss twice.** One quiet period does not reset the count; two consecutive ones do. This is the rule Finch and Loop Habit Tracker use, and Ribbon already has precedent in the streak's weekly grace day.

**Alternatives rejected.**

| Alternative | Why rejected |
|---|---|
| Book breaks like a conventional streak | Turns a keepsake into a record of failure (above) |
| A second streak beside the existing prompt streak | Two competing streaks is precisely the clutter disease in P1. The Book's count must either absorb or clearly outrank the prompt streak |
| Points and levels, kept and merely surfaced | Founder rejected numeric progression explicitly and repeatedly; also fails the "visible near target" requirement |

### 5.2 Structure, revised by the data

My initial recommendation was **week-pages inside month-chapters**. The production numbers argue against it.

At current velocity a weekly page holds roughly **1.8 memories, 0.7 notes and under 3 mutual prompt days** for a typical paired couple. Most weekly pages would be thin or quiet, so the "quiet page" state would become the norm rather than the exception, which undermines the entire emotional premise.

**Revised recommendation: the readable unit is a month.** A monthly spread holds roughly 7 memories, 3 notes and 23 prompt answers, which is a page worth opening.

| Unit | Role |
|---|---|
| **Month** | The page you read and browse. Rich enough to be worth returning to. |
| **Week** | The consistency unit. Fast enough feedback to shape behaviour. |
| **Year** | The volume. The unit for the annual retrospective (§5.6). |

So: consistency is counted weekly, the artifact is read monthly. This keeps the feedback loop tight without producing 52 thin pages a year.

### 5.3 What goes in

This is the hardest design question in the document and it is what separates a keepsake from a database dump.

| Tier | Content | Rationale |
|---|---|---|
| **Always** | Memories and photos, love notes, milestones falling in the period, mutual prompt answers, wishes that came true | Already deliberate, already authored |
| **Only if marked** | Chat messages that were hearted or explicitly kept | See below |
| **Never** | Secret chat, sealed capsules before their reveal date, secret wishlist gift plans | See below |

**On chat.** 723 messages, 22 ever marked. Including chat wholesale would make The Book roughly two thirds "ok" and "lol". Marked-only yields about 3% of chat, which is a naturally selective signal. Ribbon already has the promotion pattern in "Add to timeline" for chat images; extending it to "Keep this" for any message is a small, consistent addition.

**On the "never" tier.** These are not filters to remember, they must be structurally impossible:

- **Secret chat** is crypto-shredded by design; surfacing it anywhere permanent defeats the entire feature.
- **Sealed capsules** must not appear before their reveal date, or The Book spoils them.
- **Secret wishlist plans** are hidden from the owner *forever*. A naive collation would spoil gifts. This is the least obvious trap in the whole design and the easiest to get wrong.

**On dates.** With one logged date in production, date reflections cannot be a load-bearing content source. Include them where they exist, but the low usage is its own problem and should be looked at separately rather than papered over by The Book.

### 5.4 What it replaces

**The Book replaces the winding path.** Points and levels retire; chapters and filled pages take their place.

If both ship, Home gains a thirteenth card and P1 gets worse. This is a deliberate one-in-one-out.

Placement:
- **Home**: one small card, "this month's page" plus the unbroken count. Sits in the slot the path occupies today.
- **Its own section** for reading, reached from Home and Explore.

### 5.5 Backfill

Every past period can be generated from existing rows, so The Book is not empty on launch.

**Honest correction:** I previously suggested couples would open it and see their whole year. At 8 weeks of history that is roughly **two monthly pages**, not a year. Still far better than an empty shell, but this is a feature that compounds, and it will be noticeably better in six months than on day one. It should be introduced in language that sets that expectation rather than overselling the first open.

### 5.6 The annual volume

Once a year, a story-format retrospective built from the year's pages.

**Ribbon already has most of the machinery.** `weekly_reflections.snapshot` freezes a real period snapshot: memory thumbnails, decrypted note excerpts, counts. It is currently used for one weekly card. That is a prototype of exactly this.

Rationale: Spotify Wrapped works on scarcity, narrative, and reflecting identity back at the user. It is the highest-anticipation mechanic available here and needs no new content type.

### 5.7 A note on naming

A ribbon is what you put in a book to keep your place. The app is called Ribbon. That coherence is currently unused and it is the kind of detail that makes a product feel authored rather than assembled.

---

## 6. Supporting changes

These share P1's root cause and are individually small. All are candidates for shipping **before** native launch; The Book is not.

### 6.1 Home: three things, not twelve

Proposed rule: **Home holds one thing that asks something, one thing that gives a feeling, and one thing that shows where you stand.**

| Role | Content |
|---|---|
| Asks | The daily prompt *or* This-or-That, not both stacked |
| Feels | The resurfaced memory, promoted to the top and made photographic |
| State | Days together, consistency count, one merged "what's ahead" line |

Everything else already has a home: to-dos and dates in Plans, pinned notes in Timeline, recaps and milestones in Explore. They sit on Home because Home was the default destination, not because they earned the position.

Three framings are available and one must be chosen: **"one thing today"** (closest to Paired, most conventional, most likely to work), **"today's page"** (fits the Book identity, more distinctive), or **"now / us"** (two zones).

### 6.2 Timeline

1. Delete the random tilt. One line, and the single highest ratio of perceived improvement to effort in the app.
2. Photos edge to edge at their real aspect ratio, capped near 4:5 so portraits do not fill the screen. Caption below, not around.
3. One card shape for notes and photos. Two visual languages in one column is half the problem.
4. One action row per card; secondary actions behind a tap.
5. Remove decorative glyph rows and reduce the fade cascade to a single fade or none.

Larger, optional, and worth discussing separately: **multiple photos per memory**, and **a photo grid view** built from existing thumbnails.

### 6.3 Occasions

Make them rare, typed and consequential. A full-screen takeover on open, differentiated by occasion type, one line of copy, one action, then gone. The occasion **adds a page to The Book**, so celebration and progression are one system rather than two gimmicks.

**The one nobody does:** a private nudge a few days *before* an anniversary, to one partner only, helping them show up. No animation competes with an app that quietly made you look thoughtful.

### 6.4 The dead-end taps

Fix the resurfaced memory link to open the memory itself, and sweep for the same pattern elsewhere.

---

## 7. Open decisions

These need a call before implementation. My recommendation is given, but each is genuinely open.

| # | Decision | Recommendation |
|---|---|---|
| 1 | Readable unit: monthly pages, or weekly? | **Monthly**, per §5.2 data |
| 2 | Chat in The Book: marked-only, explicit keep, or excluded in v1? | **Marked-only**, extending the existing promotion pattern |
| 3 | Does The Book replace the winding path? | **Yes.** Strongly held |
| 4 | Deleted content: disappears from old pages, or page keeps what it froze? | **Freeze selection and layout, resolve content live**, so deletion still wins |
| 5 | Placement: own tab, or section from Home and Explore? | **Section**, not a fifth tab |
| 6 | Relationship to the existing prompt streak: absorb, or coexist? | Unresolved. Coexisting risks two competing streaks |
| 7 | Home framing: "one thing today", "today's page", or "now / us"? | Unresolved. Depends on how central The Book becomes |

---

## 8. Phasing

| Phase | Content | Risk | Ship relative to native launch |
|---|---|---|---|
| **0** | Dead-end taps, delete tilt/glyphs/fade cascade | Very low | Before |
| **1** | Home reduced to three things; photo treatment | Low, mostly deletion | Before |
| **2** | The Book, read-only: generate pages from existing data, browse by month and year, backfill | Medium | After |
| **3** | Consistency layer, Home card, retire the winding path | Medium | After |
| **4** | Curation ("keep this", cover photo, a line per period) | Medium | After |
| **5** | Annual volume, occasions writing pages | Higher | After |

Phase 2 is the smallest version that delivers the founder's actual request ("a way to go back and see it") and introduces no new mechanics, so it can be validated before any progression change is committed to.

**Recommendation: do not rebuild progression before native launch.** Shipping a half-changed progression system is worse than shipping the current one.

---

## 9. Risks

| Risk | Severity | Mitigation |
|---|---|---|
| Secret chat, sealed capsules or secret gift plans leak into The Book | **Critical.** Breaks explicit privacy promises and spoils gifts | Exclusion enforced at the query layer, not the view layer; regression tests per source |
| The Book loads full-resolution photos | High. Violates the existing performance contract | Thumbnails only; one period at a time |
| Book feels empty at launch | Medium | Backfill; honest introductory copy per §5.5 |
| 
Two competing streaks confuse users | Medium | Resolve open decision 6 before Phase 3 |
| Old pages change under users as content is edited | Medium | Open decision 4 |
| Scope creep turns Phase 2 into all five phases | Medium | Phase 2 ships read-only with no new mechanics |

---

## 10. How we would know it worked

Ribbon already has the instrumentation for all of these (admin dashboard plus structured logs).

| Measure | Why it is the right one |
|---|---|
| Share of paired couples with a non-quiet period, week over week | Direct read on whether consistency improved |
| Return visits to The Book after first view | Distinguishes a keepsake from a novelty |
| Median sections rendered per Home load, before and after | Concrete check that P1 actually got fixed |
| Marked ("kept") messages per couple | Whether curation is used, or chat should be excluded outright |
| Distinct features used per person | Existing dashboard metric; guards against The Book cannibalising the rest |

An honest caveat: at 16 people and 6 paired couples, none of these will be statistically meaningful for some time. They are directional instrumentation, not evidence.

---

## Appendix: sources

- [Paired rebrand and illustration system](https://www.paired.com/press/paired-rebrand-announcement)
- [Paired product teardown](https://screensdesign.com/showcase/paired-couples-relationship)
- [Duolingo streak design](https://yukaichou.com/gamification-study/master-the-art-of-streak-design-for-short-term-engagement-and-long-term-success/)
- [Psychology of streak design, and shame](https://uxmag.medium.com/the-psychology-of-hot-streak-game-design-how-to-keep-players-coming-back-every-day-without-shame-3dde153f239c)
- [Spotify Wrapped behavioural analysis](https://irrationallabs.com/blog/spotify-wrapped-behavioral-science/)
- [Meaningful gamification and narrative over points](https://medium.com/design-bootcamp/the-story-behind-meaningful-gamification-2f0432f77162)
- [Forgiving habit design: Finch, Loop, "never miss twice"](https://habi.app/insights/streaks-alternatives/)
- [Day One "On This Day"](https://dayoneapp.com/features/)
- [Card UI and visual hierarchy guidance](https://www.ramotion.com/blog/card-ui-design/)
- [Couples widgets and daily ritual](https://www.smushapp.com/blog/best-couples-widget-apps-2026)
