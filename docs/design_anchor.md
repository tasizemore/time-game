# Project Design Anchor: Temporal Grand Strategy (v2)

## Concept & Core Fantasy
Think Battlefleet Gothic: Armada 2 or Civilization on the strategic layer, paired with Empire at War-style tactical space battles.

You run a galaxy-spanning military campaign where history is an active front line rather than a locked record. On the turn-based galactic map, you build up worlds, manage fleets, and push into enemy territory while also fighting across a rolling mutable window of past turns. You can revise past production or fleet orders, ship resources backward at a tax, or send Present-day units into earlier turns to reinforce a lost battle (even fighting alongside their own past selves). Changes do not overwrite the Present instantly; they ripple forward as Time Waves that move faster than normal time, forcing hard trade-offs between fixing the past and leaving your Present empire exposed. When fleets clash, the game shifts into real-time 2D isometric space combat where you command every friendly ship on the field directly.

## Strategic Layer (Turn-Based Galactic Map)
- **Empire & War Focus:** Galaxy-spanning war is the core loop, backed by economic and defensive structures that grow production, fortify systems, and make planets harder to crack.
- **Production Resources:** Two primary production resources, working names **Metal** and **Crystal**, fund structures, planetary upgrades, and fleet construction.
- **Map & Production Structure:** Fleets move across a galactic node graph (baseline 1 graph hop per turn). Owned systems run a 1-slot-at-a-time FIFO multi-turn production queue for structures and units (paid upfront, 100% refunded on cancel, lost if captured).
- **Turn Prompts (Civilization-Style):** Each turn, the game actively prompts the player to cycle through idle systems and unassigned units so nothing sits wasted unless the player explicitly skips or holds it.
- **Victory Condition (Present-Anchored Homeworlds):** The default objective is capturing the enemy Homeworld. Homeworlds are **chronally anchored in the Present** and cannot be captured in the past. If a player's Present Homeworld falls while they already have an active Time Wave in flight (Contested Collapse / `wave_grace` mode), their Temporal Core goes offline (no new temporal orders or jumps), giving that in-flight wave one chance to reach the Present and save the capital before defeat locks in.

## Combat Resolution & Tactical Space Battles
- **Between-Turn Resolution:** Combat is expected to resolve **between turns** to support double-blind turn execution between players.
- **Empire at War-Style 2D Isometric Battles:** Engagements transition to real-time tactical space battles on a 2D isometric map with no mid-battle timeline scrubbing. Players command their fleet against enemy fleets and any static orbital/system defenses present at that node.
- **Full Player Agency:** Every player-involved battle (Present turn, past intervention, or altered wave-front clash) offers **Auto-Resolve** or **Fight Tactically**. When fighting tactically, the player directly controls all friendly units on the field, including both original historical forces and time-injected reinforcements (never passive AI ghost armies).
- **Ship Scale & Multi-Hardpoint Combat:** Ships of all sizes participate. Larger frigates and capital ships feature multiple destructible hardpoints (weapons, engines, shields, etc.) that create tactical focus-fire decisions.
- **Direct-Fire Weaponry:** Combat emphasizes readable, direct-fire weapons (lasers, plasma cannons, line-of-sight missiles, and proton torpedoes) rather than realistic standoff ordnance like long-range guided missiles or autonomous drone swarms.
- **Simple Fog of War:** Tactical maps use a straightforward line-of-sight (LOS) fog-of-war system.
- **Strategic Consequences:** Once a battle concludes, the player returns to the turn-based galactic map where losses, surviving hulls, damaged structures, and system ownership immediately update.

## Visual Direction & Combat Readability
- **Distinct Faction Silhouettes:** Tactical clarity relies on strongly differentiated faction visual philosophies rather than noisy detail (for example: sharp angular hulls for one faction, organic designs for another, and sailing-ship-inspired profiles for a third).
- **Layered Damage VFX:** Ships and individual hardpoints display layered visual damage states (scarring, venting, arcing, fires, and structural breaks) as they take fire so fleet health reads cleanly at a glance.

## Time Travel & the Chronium Economy
In addition to Metal and Crystal, players passively receive **Chronium**, a meta-temporal resource always generated in the Present at a steady baseline rate (modifiable only by select late-game upgrades or structures).

### Core Chronium Actions
1. **Timeline View & Retroactive Orders:**
   - Players can scrub their strategic map view to inspect the galaxy **as they knew it** on past turns (respecting historical intel).
   - Within a limited mutable window (baseline **Temporal Reach** of 8 turns on small maps, expandable via Chronoscope infrastructure up to a sliding **Crystallization Cap**), players can spend Chronium to issue different past actions, such as altering production queues or rerouting unit moves.
   - Retroactive orders obey a **Dual-Resource rule**: they consume both the local historical assets available on that turn (Metal, Crystal, shipyard capacity, or idle units) and Present Chronium.
   - Chronium cost scales with **how far back** the turn is, the **magnitude/elaborateness** of the change, and local **Chronal Scars** (2x, 3x multipliers for repeat edits at the same time/node).
2. **Backward Unit Projection (Mid-Game Time Structure):**
   - Requires a built mid-game temporal structure (working name: **Chrono Relay** / Time Gate) to send Present units backward in time.
   - Cost scales with temporal depth and total unit count/size (mass).
   - **Time Only, Not Space:** Backward jumps move strictly through time at the unit's current spatial node (zero spatial hops). Friendly Homeworlds accept backward arrivals; enemy Homeworlds remain Present-only targets.
   - Projected units vanish from the Present immediately (creating Present vulnerability) and live forward from their target past turn. Arriving units enter 1-turn **Jump Arrival Recovery** (they can fight or defend at the arrival node immediately, then march outward across hyperlanes starting the next historical turn).
   - **Coexisting Self-Copies:** Because a projected unit enters a turn where its earlier self may already exist, **two copies of the same ship (past self and present self) can exist and fight together in the same battle.**
3. **Forward Unit Recall (Mid-Game Time Structure):**
   - Units operating in the past at a node with an active mid-game time structure can spend Chronium to jump **forward in time** to a future turn (or the Present) where that structure still exists.
4. **Backward Resource Transfer:**
   - Players can send Metal and Crystal into past turns at the cost of Chronium **plus a significant resource tax**, allowing emergency historical funding without breaking the economy through compounding loops.

### Time Waves, Causality & Time Sickness
- **Finite-Speed Time Waves:** Past changes never overwrite the Present instantaneously. Every temporal edit or backward arrival spawns a **Time Wave** that ripples forward faster than normal time (default +3 historical turns per End Turn vs. +1 Present turn, for a net +2 catch-up per round). Players can plot optimistic multi-turn chains ahead of an active wave, knowing downstream orders may clamp or skip if an earlier wave turn resolves differently.
- **Spatial-Temporal Locality:** Deterministic RNG hashes by `(matchSeed, turn, nodeId)` so editing one theater never butterfly-scrambles unrelated fronts. Active Wave Crests, ETAs, and Present wave-impact badges keep two-state causality readable on the galactic map.
- **Time Sickness & Paradox Handling:** A **Time Sickness** debuff balances temporal projection and punishes paradoxes without deleting units on grandfather paradoxes:
  - *Anachronistic Strain (Chronal Drift):* Future hulls jumped backward accumulate scaling combat penalties per turn spent before their origin turn (prototype baseline: -10% combat power per turn, capped at -40%), cleared by docking/stabilizing at a controlled mid-game time structure.
  - *Paradox Penalty (Chronally Unmoored):* If rewriting history erases a departing jumper's origin (a grandfather paradox), the unit is **not deleted**. Instead, it suffers severe Time Sickness (prototype baseline: -35% stats/combat power and locked out of further time jumps, curable by holding 1 idle turn at a controlled time structure).

## Faction Pillars (Secondary / Prototype Framework)
All major factions share the core Chronium, Time Wave, and mid-game time structure loop while expressing distinct visual design philosophies and asymmetric temporal specialties:
- **The Hegemony (Deep-Time Industry & Chronal Anchors):** Heavy industry and high-firepower capital ships (candidate silhouette: sharp angular hulls). Flat depth scaling for deep historical plays (5 to 8+ turns back) and deployable **Chronal Anchors** (-25% Chronium cost for launches/edits from anchored hubs).
- **The Vanguard (Temporal Debt & Agile Rewinds):** High-mobility strike fleets (candidate silhouette: sailing-ship-inspired hulls). Cheap 1 to 3 turn tactical rewrites plus **Temporal Debt**: borrows elite future units into the Present on a strict 3-turn repayment timer to hold a stripped front while waiting on a Time Wave. Defaulting repossesses the unit, wipes Chronium to 0 (-50% Chronium income for 2 turns), and applies a 1-turn Paradox Stun halting production at the summoning node.
- **The Syndicate (Chronal Subversion):** Stealth and underworld specialists (candidate silhouette: organic ship designs). Sends near-zero-mass agents into the past to disrupt economies, bribe garrisons, or disable orbital defenses before a battle starts.
- **Minor Factions (Chronally Blind Playground):** Independent systems that cannot time-travel or detect incoming Time Waves. They fortify heavily over time, rewarding players who uproot or isolate them earlier in the timeline before crystallization locks their defenses in.

## Core Design Guardrails (For Development & AI Agents)
1. **Strategic Time, Present-Tense Tactical Combat:** Time travel, Chronium spending, and Time Waves live strictly on the turn-based strategic layer. Tactical combat stays discrete, real-time, 2D isometric, direct-fire, and free of mid-battle scrubbing.
2. **Double-Blind Readiness & Turn Discipline:** Structure strategic turn resolution so combat fires cleanly between turns for double-blind play, backed by Civilization-style prompts that flag idle systems and units before turn end.
3. **Readable Tactical Scale:** Prioritize unmistakable faction silhouettes, multi-hardpoint capital ship targeting, simple LOS fog of war, direct-fire projectiles, and layered visual damage states over photorealistic clutter or standoff missile spam.
4. **Full Player Agency (Including Self-Duplicates):** Replaying or reinforcing a past engagement preserves historical context while giving the player direct control over every friendly ship on the field, including coexisting past and present copies of the same unit.
5. **Present as Center of Gravity & Anti-Cheese:** Present-only passive Chronium generation, mid-game time structure gating for unit jumps, strict zero-hop vertical jumps plus arrival recovery, taxed backward resource transfers, Chronal Scars, Time Sickness penalties (no unit deletion on paradoxes), and Present-anchored Homeworlds keep the Present decisive and prevent temporal exploits.
6. **Legible, Local Causality:** Enforce deterministic spatial-temporal locality so unrelated theaters stay stable, and surface Time Wave crests, ETAs, and Time Sickness states cleanly in the UI.