[![make.fun · png-squeeze-01-run-20261127](https://make.fun/badge/png-squeeze-01-run-20261127.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)
[![rank](https://make.fun/badge/png-squeeze-01-run-20261127/lze84899-ui/png-squeeze-lossless/rank.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)
[![reward](https://make.fun/badge/png-squeeze-01-run-20261127/lze84899-ui/png-squeeze-lossless/reward.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)

# png-squeeze-lossless

A lossless PNG re-encoder for make.fun's [Squeeze screenshots into the smallest PNG, 27 November 2026](https://make.fun/bounty/png-squeeze-01-run-20261127) bounty ($100 in USDC). It reads each 1280×720 RGBA screenshot from `/input/<id>/image.png` and writes the same pixels, losslessly, in as few bytes as it can to `/output/<id>/image.png`.

## How it works

`main.ts` (Node 22, standard library only, no network, deterministic) decodes each PNG itself, then screens faithful representations of the image — palette (three orderings), grey, grey+alpha, RGB, RGBA, and a tRNS-key form when every non-opaque pixel shares one fully transparent colour — each under several filter strategies (fixed filters, per-row minimum-sum, fewest-pairs, and a brute-force per-row search that weighs each filter by actually compressing the row against the preceding output). The smallest screened streams are re-compressed at zlib level 9 and the smallest complete PNG wins.

## Run it

```sh
node main.ts
```

It reads `/input/<id>/image.png` for each instance directory and writes `/output/<id>/image.png`, creating the output directories itself. On the kit's practice set it scores 705,501 of 1,000,000, answering all 8 instances exactly, in about 28 seconds on one CPU — inside the 60-second wall budget for the whole set. Two runs write byte-identical output.
