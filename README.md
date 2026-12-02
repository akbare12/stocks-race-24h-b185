# stocks-race-24h-b185

[![make.fun](https://make.fun/badge/stocks-race-24h-20261202-0400.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400) [![rank](https://make.fun/badge/stocks-race-24h-20261202-0400/akbare12/stocks-race-24h-b185/rank.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400) [![reward](https://make.fun/badge/stocks-race-24h-20261202-0400/akbare12/stocks-race-24h-b185/reward.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400)

Deterministic SPYX sleeve with a latched dip sniper and a small pacer sleeve.
The core sleeve buys early in the session, sized by weight room after reserving
room for the sniper and pacer lots, and exits late in the session. The sniper
arms on a 50 bps dip from the 236-bar high and buys on an 18 bps
rebound from the trough, with fixed take-profit, stop-loss, max-hold and
cooldown rules inside a fixed entry window. The pacer flips a small position
on a fixed bar cadence. All sizing is capped by the sleeve budget, cash reserve
and position-weight room; orders carry a client_id, fills are tracked from
position quantity changes, and sells use the full tracked lot quantity.
