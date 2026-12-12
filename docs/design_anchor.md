# Project Design Anchor: Temporal Grand Strategy (Hybrid Model)

## Core Fantasy & Player Experience
You lead a sprawling military campaign where history is a contested front line, not a settled record. On the strategic map, you wage war across space and a rolling window of recent history—reading how past defeats snowballed into present crises and deciding which decisive battles are worth rewriting. When you commit future firepower to a past battle, you drop directly into the tactical fight with full command of **both** your original forces and your newly arrived reinforcements. Victory feels like turning a doomed last stand into an ambush—combining hindsight, superior modern hardware, and sharper tactics to bend the strategic timeline in your favor.

## What the Player Actually Does
- **Expand & Produce in the Present:** Capture territory, manage supply lines, advance asymmetric tech trees, and build fleets or armies. The present remains the primary theater where wars are won and economies grow.
- **Scrub Recent History:** Pan smoothly across a rolling historical window of recent turns or cycles to inspect past battle sites, trace where a front collapsed, and identify high-leverage "hinge points" before they crystallize into permanent history.
- **Commit Temporal Interventions:** Spend finite temporal energy (scaling with force mass and time depth) to project modern units, borrow future reinforcements, or insert covert assets into the recent past.
- **Take Full Command on Tactical Replays:** Fight clean, present-tense RTS skirmishes with no mid-battle timeline scrubbing. When intervening in a past battle, inherit the **locked original deployment** alongside your newly arrived forces and actively command the entire combined army yourself.
- **Exploit Hindsight & Outmaneuver Minor Factions:** Outsmart chronally blind minor factions that turtle into heavily fortified strongholds in the present by striking their unguarded early outposts in the past—before the rolling event horizon locks their defenses permanently.
- **Manage Cascading Ripples:** Watch altered battle outcomes recalculate ownership, supply lines, and force survival forward toward the present, balancing the cost of rewriting history against leaving your present front exposed.

## Faction Pillars
- **The Hegemony (Brute-Force Projection & Crystallization):** Heavy industry and slow, high-firepower forces. Projects late-game units backward through gates to smash key battles and deploys anchors to lock core worlds into permanent history early.
- **The Vanguard (Temporal Debt):** Dispersed, high-mobility strike forces. Summons elite units *from the future* into the present for sudden ambush spikes, then scrambles to manufacture and repay those units before the paradox timer expires.
- **The Syndicate (Chronal Subversion):** Stealth and underworld specialists. Sends near-zero-mass agents into the past to corrupt economies, bribe garrisons, or disable defenses before a battle even begins.
- **Minor Factions (Chronally Blind Playground):** Pirates, militias, and independent worlds that cannot time-travel or detect intrusions. Left alone, they stack formidable static defenses over time—rewarding skilled players who harvest them cheaply in the past before horizon decay sets in.

## Core Design Guardrails (For Development & AI Agents)
1. **Strategic Time, Tactical Focus:** Time travel lives strictly on the strategic layer; tactical battles remain discrete, present-tense RTS instances.
2. **Locked Deployment, Full Player Agency:** Replaying a battle locks the original starting forces and layout, but the player always controls **all** friendly units on the field—never passive AI ghost armies.
3. **The Present Is the Center of Gravity:** Escalating temporal costs, finite energy pools, and a sliding event horizon prevent players from camping early turns or abandoning present-day expansion.
4. **Legible Strategic Consequences:** Rewritten battles propagate forward across the strategic graph in clear, deterministic steps so players always understand *why* the map changed.
5. **Asymmetric Temporal Identity:** Major factions interact with time through distinct strategic verbs, while minor factions remain chronally blind to anchor onboarding and create resource-allocation tension.