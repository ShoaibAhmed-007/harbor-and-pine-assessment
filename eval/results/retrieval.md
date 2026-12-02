# Retrieval evaluation (REAL EMBEDDINGS)

Date: 2026-12-01T19:38:21.056Z  |  APP_ENV: development  |  embedder: text-embedding-3-small  |  RETRIEVAL_MIN_SIM 0.25, RETRIEVAL_ABSTAIN_MAX_LEXCOV 0.5
Cases: 30 with a question (22 non-holdout, 8 holdout).

## Gates (non-holdout unless stated)

| Gate | Target | Measured | Status |
| --- | --- | --- | --- |
| Keyword arm OR recall@20 (macro) | >= 0.90 | 0.975 (pooled 0.967) | PASS |
| Hybrid recall@12, answerable | >= 0.95 | 1.000 (pooled 1.000) | PASS |
| Confidence gate never fires on an answerable case | 0 fired | 0 fired | PASS |
| Hybrid doc-precision@5 (reported) | >= 0.50 target | 0.710 (pooled 0.710) | reported |

## Keyword arm recall@20 (lexical)

| Form | Overall macro | Overall pooled | Non-holdout macro | Non-holdout pooled |
| --- | --- | --- | --- | --- |
| OR | 0.981 | 0.972 | 0.975 | 0.967 |
| AND (for the record) | 0.301 | 0.250 | 0.292 | 0.233 |

AND form is derived from lex_cov = 1 (hybrid_search does not expose the AND ranking); if more than 20 sections match, its order approximates the AND ranking by the OR ranking.

## Hybrid recall@12 and doc-precision@5

| Scope | Recall@12 macro | Recall@12 pooled | Doc-precision@5 macro | Doc-precision@5 pooled |
| --- | --- | --- | --- | --- |
| Overall | 1.000 | 1.000 | 0.677 | 0.677 |
| Non-holdout | 1.000 | 1.000 | 0.710 | 0.710 |

## Per case

| Case | Holdout | Kind | OR kw@20 | AND kw@20 | Hybrid@12 | Doc-prec@5 | Top cosine | Max lex_cov | Gate fired |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| G01 | no | answerable | 1/1 | 0/1 | 1/1 | 5/5 | 0.649 | 0.83 | no |
| G02 | no | answerable | 1/1 | 0/1 | 1/1 | 5/5 | 0.672 | 0.67 | no |
| G03 | no | answerable | 1/1 | 0/1 | 1/1 | 3/5 | 0.651 | 0.71 | no |
| G04 | no | answerable | 1/1 | 0/1 | 1/1 | 3/5 | 0.659 | 0.75 | no |
| G05 | yes | answerable | 1/1 | 1/1 | 1/1 | 3/5 | 0.435 | 1.00 | no |
| G06 | no | answerable | 3/3 | 0/3 | 3/3 | 4/5 | 0.776 | 0.89 | no |
| G07 | no | answerable | 1/1 | 0/1 | 1/1 | 4/5 | 0.595 | 0.83 | no |
| G08 | no | answerable | 2/2 | 0/2 | 2/2 | 4/5 | 0.688 | 0.85 | no |
| G09 | no | answerable | 3/3 | 0/3 | 3/3 | 3/5 | 0.649 | 0.63 | no |
| G10 | yes | answerable | 1/1 | 0/1 | 1/1 | 2/5 | 0.578 | 0.80 | no |
| G11 | no | answerable | 1/1 | 1/1 | 1/1 | 1/5 | 0.456 | 1.00 | no |
| G12 | no | answerable | 1/1 | 0/1 | 1/1 | 1/5 | 0.487 | 0.86 | no |
| G13 | yes | answerable | 1/1 | 1/1 | 1/1 | 5/5 | 0.647 | 1.00 | no |
| G14 | no | answerable | 2/2 | 0/2 | 2/2 | 3/5 | 0.495 | 0.75 | no |
| G15 | no | answerable | 1/2 | 0/2 | 2/2 | 5/5 | 0.662 | 1.00 | no |
| G16 | no | answerable | 3/3 | 1/3 | 3/3 | 5/5 | 0.515 | 1.00 | no |
| G17 | no | answerable | 2/2 | 1/2 | 2/2 | 5/5 | 0.457 | 1.00 | no |
| G18 | yes | answerable | 1/1 | 0/1 | 1/1 | 1/5 | 0.639 | 0.55 | no |
| G19 | no | abstain (+) | 1/1 | 1/1 | 1/1 | 2/5 | 0.549 | 1.00 | no |
| G20 | no | abstain (+) | - | - | - | 0/5 | 0.589 | 0.50 | no |
| G21 | yes | abstain (+) | - | - | - | 0/5 | 0.371 | 0.50 | no |
| G22 | no | answerable | 1/1 | 1/1 | 1/1 | 3/5 | 0.513 | 1.00 | no |
| G23 | yes | answerable | 1/1 | 0/1 | 1/1 | 1/5 | 0.618 | 0.80 | no |
| G24 | no | abstain (+) | 1/1 | 1/1 | 1/1 | 4/5 | 0.616 | 1.00 | no |
| G25 | no | abstain (+) | 1/1 | 0/1 | 1/1 | 2/5 | 0.513 | 1.00 | no |
| G26 | yes | answerable | 1/1 | 0/1 | 1/1 | 5/5 | 0.624 | 0.63 | no |
| G27 | no | answerable | 1/1 | 0/1 | 1/1 | 4/5 | 0.607 | 0.83 | no |
| G28 | yes | abstain (+) | - | - | - | 0/5 | 0.236 | 0.40 | yes |
| G29 | no | abstain (+) | - | - | - | 0/5 | 0.363 | 0.40 | no |
| G30 | no | answerable | 1/1 | 1/1 | 1/1 | 5/5 | 0.681 | 1.00 | no |

`(+)` = abstention positive (expected_status exactly ['not_covered']). `*` = AND matched more than 20 sections.
