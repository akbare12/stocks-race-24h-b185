# stocks-race-24h-b185

[![make.fun](https://make.fun/badge/stocks-race-24h-20261202-0400.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400) [![rank](https://make.fun/badge/stocks-race-24h-20261202-0400/akbare12/stocks-race-24h-b185/rank.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400) [![reward](https://make.fun/badge/stocks-race-24h-20261202-0400/akbare12/stocks-race-24h-b185/reward.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400)

Deterministic SPYX sleeve with a latched dip sniper and a small pacer sleeve.
Core sleeve enters early and exits late in the session; the sniper arms on a
50 bps dip from the 236-bar high and buys on an 18 bps rebound from the trough,
with fixed take-profit, stop-loss, max-hold and cooldown rules. The pacer flips
a small position on a fixed bar cadence. All sizing is capped by cash reserve
and position-weight room, fills are matched by client_id, and sells use the
full tracked lot quantity.
