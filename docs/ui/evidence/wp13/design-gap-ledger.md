# MP-WP13 design gap ledger

The guide shows neither a choice of idle lock time nor a sharing failure after unlock.

| Gap | Person's job | Where | Pattern used |
| --- | --- | --- | --- |
| Idle lock time | "Choose when Abadika locks when I am not using it." | Settings > Privacy & lock, inside the **Lock Abadika now** row | The existing settings select next to the existing button. A separate row would pass the card's seven-row limit. |
| Sharing did not come back | "Know that my AI apps cannot read, and what to do." | Connections, above the access list | The existing danger banner with its secondary action, **Keep sharing off**. |

## Behaviour behind the words

- Idle choices are 30 minutes (default, also for existing installs), 1 hour, 4 hours and never. Sleep always locks.
- Sharing returns after unlock only if the owner left it on. Turning it off removes the remembered choice first.
- Web access (Funnel) is not restored.

## Copy (English and Indonesian)

Keys `set.lockV` (changed), `set.idle`, `set.idle.offV`, `set.idle.30`, `set.idle.60`, `set.idle.240`, `set.idle.off`,
`conn.shareStartFailed`, `conn.shareStartFailedV`, `conn.shareKeepOff`, `conn.shareNotSaved`.

## Evidence

`node scripts/ui2-wp13-visual.mjs`: real shell and pages, mocked native layer, synthetic data. Light and dark,
English and Indonesian, wide, laptop and narrow.

## Not checked

The owner tried the release build of `4a14779c` with a separate data folder and reported it fine; the steps were
not itemised. The changes after that commit (including **Keep sharing off**) are **NOT_RUN** on the real app.
