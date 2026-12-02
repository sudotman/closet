# closet · tagging notes

How the tag suggestions got to where they are, and what changed along the way.
For how tagging works today, see the README (*Understand → Tags*).

## The December 2026 tag scheme

Tags became **topics, not formats**: whether something is a video, a photo, a
link or a note is its kind, so no tag repeats it. The current set is `cyber`,
`film`, `games`, `history`, `home`, `music`, `philosophy`, `reading` and
`work`, each described in `glossary.json`.

Old tags were mapped as follows, so a search, Space or link that uses one of
them may need updating:

| old | now |
|---|---|
| `life`, `wisdom` | `philosophy` |
| `useful` | removed (always appeared with `cyber`) |
| `social` | `work` |
| `art` | `film` or `games`, per entry |
| `video`, `photo`, `link`, `note` | removed: the entry's kind says this |

## Text tagger, measured

All numbers come from `npm run eval-tags` (in `tools/enrich`) on the same
archive: hide each entry's tags, predict them, compare.

| setup | precision | recall |
|---|---|---|
| old 15 tags, neighbours only | 65% | 51% |
| old tags, videos read properly | 70% | 51% |
| old tags + glossary | 81% | 57% |
| old tags + glossary + made-up examples | 70% | 55% (dropped) |
| 8 topic tags, neighbours only | 72% | 46% |
| 8 topic tags + glossary | 71% | 71% |
| after a first review round, + `history` (current) | **88%** | **72%** |

The old-tag numbers look better than they were. `video` on every YouTube link
and `cyber`/`useful` always appearing together were easy hits that told you
nothing.

Lessons:

- **Descriptions beat examples.** One line per tag in `glossary.json` helped
  a lot. Made-up example entries per tag measured worse and were dropped.
- **Reviewing teaches the tagger.** Accepted suggestions become hand tags,
  and hand tags are what the neighbour vote reads.
- **Fewer, distinct tags.** Two tags that always appear together can't be
  told apart, by you or by the tagger.

## Vision (CLIP), measured

`npm run eval-vision` runs on the archive's five hand-tagged images with the
8-tag scheme:

| setup | precision | recall |
|---|---|---|
| text only | 50% | 43% |
| CLIP alone | 60% | 43% |
| both | 50% | 71% |

Thresholds (`tools/enrich/lib/vision.mjs`): a kind needs a score of ≥ 0.85. A
tag has to beat a neutral baseline, score ≥ 0.2, and lead the next tag by 0.1.
Five images is too few to trust. Re-measure as the archive grows.
