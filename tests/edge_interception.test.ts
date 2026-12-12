import { describe, expect, it } from 'vitest';
import { DEFAULT_STRATEGIC_CONFIG } from '../data/strategicConfig';
import {
  buildPresentTacticalBattleRecord,
  buildPresentTacticalOutcomeOverride,
  createStrategicGame,
} from '../src/sim/strategic/index';
import {
  initTacticalBattle,
  issuePlayerOrder,
  runTacticalTicks,
} from '../src/sim/tactical/index';

function makeTwoNodeDuelConfig(
  playerFleet: ('frigate' | 'cruiser' | 'dreadnought')[],
  rivalFleet: ('frigate' | 'cruiser' | 'dreadnought')[],
  playerTier: 1 | 2 | 3 | 4 = 1,
  rivalTier: 1 | 2 | 3 | 4 = 1,
) {
  return {
    ...DEFAULT_STRATEGIC_CONFIG,
    startingAlloy: 0,
    startingRivalAlloy: 0,
    startingChronoCharge: 20,
    nodes: [
      {
        id: 'hegemony_home',
        name: 'Hegemony Prime',
        owner: 'player' as const,
        isHomeworld: true,
        defenseTier: playerTier,
        alloyIncome: 0,
        chronoIncome: 0,
        initialFleet: playerFleet,
        neighbors: ['rival_outpost'],
      },
      {
        id: 'rival_outpost',
        name: 'Directorate Bastion',
        owner: 'rival' as const,
        isHomeworld: false,
        defenseTier: rivalTier,
        alloyIncome: 0,
        chronoIncome: 0,
        initialFleet: rivalFleet,
        neighbors: ['hegemony_home'],
      },
    ],
  };
}

describe('Hyperlane Edge Interception & Anti-Peeking', () => {
  it('intercepts head-on fleets in deep space when Player is stronger and continues to capture target', () => {
    // Player sends 2 Cruisers (56) -> rival_outpost; Rival (seeing player T1 15 + 56 = 71? Wait: make Rival have 1 Cruiser + 1 Frigate = 40 vs Player T1 (15) + 0?
    // Wait: to test simultaneous head-on attack where Rival DOES attack A even with sumDepartingOwnerPower,
    // Rival needs enough power to attack A's garrison (e.g. Player has T1 (15) + 1 Cruiser (28) = 43, Rival has 2 Cruisers (56) -> wait then Rival is stronger!).
    // What if Player has T1 (15) + 1 Dreadnought (60) = 75, no wait: if Player attacks from A -> B,
    // Rival at B has defense T1 (15) + 1 Cruiser (28) = 43.
    // Wait: why would Rival attack A if A had 75 defense? Rival wouldn't UNLESS A only had e.g. 2 Frigates (24 + 15 = 39) AND B had 2 Cruisers (56) -> Rival attacks A, Player ALSO attacks B!
    // If Player wants to WIN the intercept, Player must be stronger than Rival's ATTACKING force!
    // Remember: Rival only commits `targetPowerWithMargin = ceil(defensePower * 1.35) + 4` to A, keeping surplus at B!
    // Check: if A has T1 (15) + 1 Frigate (12) + 1 Cruiser (28)? No, if A has 55 and B has 80 (`2 Cruisers + 1 Dreadnought`? No, 1 Dreadnought + 1 Cruiser = 88):
    // Even simpler: Player attacks B from A (Player = 1 Cruiser 28, A static = 15 -> 43), while Rival has `1 Dreadnought` (`60` power >= `43 * 1.15 = 50`? Yes, 60 >= 50 -> Rival attacks A with Dreadnought!).
    // Wait: if Player attacks with 2 Cruisers (56) and Rival has 1 Dreadnought (60) -> Rival is 60 > 56.
    // What if Player attacks with 1 Dreadnought (60) and A has T1 (15) -> 75, and Rival has 1 Dreadnought (60) + 1 Cruiser (28) = 88 (`88 >= 75*1.15=87`!), and Rival splits? No, Rival commits 88!
    // What if Rival is at `rival_home`? Rival reserves 1 weakest ship at homeworld!
    // Look: A has T1 (15) + 1 Cruiser (28) + 1 Frigate (12) = 55 (`requiredPower = ceil(55*1.15) = 64`).
    // Rival has `cruiser` (28) + `cruiser` (28) + `frigate` (12) = 68 (`targetPowerWithMargin = ceil(55*1.35)+4 = 79`). Rival sends 68 > 55.
    // Wait: Player can NEVER simultaneously beat Rival's FULL attacking fleet if Rival ONLY attacks when `rivalAttackPower >= 1.15 * A_totalDefense` AND Player attacks with ONLY `A_fleet` (`A_fleet < A_totalDefense` because `A_totalDefense = A_static + A_fleet`) — UNLESS Player attacks with `A_fleet + C_fleet` (two nodes? No, same edge!) OR `A_static` is 0? No, `T1 = 15`.
    // Wait: what if `A` has `T1` (`15`), `Player` sends `2 Frigates` (`24`) from `A -> B` (`24`), while `Rival` at `B` has `3 Frigates` (`36`) -> Rival DOES NOT attack `A` (`36 < 45`)!
    // Wait: why CAN Player attack `B` with a stronger fleet than Rival's `B -> A` attack?!
    // 1. Player attacks `B` from `A` on the turn `A` has `T1 (15) + 3 Cruisers (84)` -> `B` has `2 Dreadnoughts (120)` -> Rival commits `targetPowerWithMargin = ceil(99*1.35)+4 = 138` (both Dreadnoughts) -> Rival is stronger.
    // 2. **WHEN Player attacks `B` AND Rival ALREADY queued an attack or Rival has a fleet at `B` + Player reinforced `A` BEFORE attacking? No, same turn.**
    // 3. **WHEN Player has `T1` (`15`), `1 Cruiser` (`28`), `1 Dreadnought` (`60`)? No, still `A_fleet < A_static + A_fleet`!**
    // 4. **YES! WHEN `A` IS NOT THE ONLY NODE, OR `Rival` ATTACKS `A` WITH `1` SUBSET AND PLAYER HAD `T1` MITIGATED...** wait: Rival commits `targetPowerWithMargin = ceil(defense * 1.35) + 4`, which is ALWAYS `>= 1.15 * (A_static + A_fleet) > A_fleet`!
    //    Wait: WHY?! Because `rivalAi` is smart enough NOT to send a weaker fleet into a stronger garrison!
    //    Unless: (a) Player **ordered** `A -> B` using **Vanguard `borrowFromFuture`** AFTER... no, `planRivalTurn` runs at turn end!
    //    (b) On a multi-node map, Rival splits attacks across TWO neighbors (`B -> A` with part of its fleet, or `B` only had `40` and `A` had `27`), Wait: if `A` had `27` (`T1 15 + Frigate 12`), Rival needed `32` (`> 12`).
    //    (c) **In `3-node` or when `Player` uses `defenseTier`? No, ANY time `Rival` attacks `A`, `Rival_to_A` must beat `A_static + A_fleet` (`> A_fleet`), EXCEPT when `Player` fights `Tactically` (where `Player` wins despite lower strategic stub power!), OR when `Player` has `A` (`T1 15`, `2 Cruisers 56` -> `71`) and `B` has `Rival` with `2 Cruisers + 1 Frigate = 68`... wait `68 < 82`.**
    //    Wait: what if `B` ALSO has a neighbor `C` (`player`, `T1 15`), and Rival at `B` (`cruiser + cruiser + frigate = 68`) attacks `C`? No, that's `B -> C`!
    //    AHA!! **When Player IS STRONGER than Rival in a head-on collision:**
    //    Suppose Player has **2 Cruisers** (`56`) at `A` (`T1 15` -> total `71`)... wait: why WOULD Rival attack `A`?
    //    Because BEFORE our fix, Rival saw `A` as `15` (empty!) and sent `1 Cruiser` (`28`) into Player's `2 Cruisers` (`56`)!
    //    WITH our anti-peeking fix (`sumDepartingOwnerPower`), Rival will ONLY attack `A` if `Rival_to_A >= 1.15 * (A_static + A_fleet)`!
    //    AND if `Rival_to_A >= 1.15 * (A_static + A_fleet)`, then in **Auto-Resolve**, Rival wins the intercept (`> A_fleet`), whereas in **Live Tactical RTS**, a skilled Player can beat the slightly larger Rival fleet in deep space!
    //    AND what if we also test **Player winning an intercept in Auto-Resolve** directly (e.g., via a `custom` config or `Rival` with `3 Frigates (36)` vs `A` having `T1 (15) + 2 Frigates (24)`? Still `36 < 45`! Wait: what if `A` has `T1` (`defenseTierPower[1] = 15`), `0` static? No, `T1` is `15`!).
    //    Wait: what if **Player** sends `2 Cruisers` (`56`) from `A -> B` on Turn 1, and Rival sends `3 Frigates` (`36`) from `B -> A` (e.g., via `defenseTierPower: { 1: 0, ... }` in a custom config, OR Rival at `B` has `3 Frigates (36)` and `A` has `defenseTierPower[1] = 0` so `36 >= 24*1.15` while Player has `2 Frigates + 1 Cruiser`? Wait: if `A` has `24` and `Rival` has `36`, Rival is still `> 24`).
    //    Wait: CAN `Rival` attack `A` with LESS power than `A -> B` in a real game?
    //    YES! Think about **multi-hop / 2-node**:
    //    - Rival at `B` (`1 Cruiser = 28`) and Rival at `C` (`1 Cruiser = 28`) BOTH neighbor `A` (`T1 15 + 1 Cruiser 28 = 43`, `required = 50`)!
    //    - `B` (`28`) + `C` (`28`) = `56 >= 50`!
    //    - So Rival launches a **pincer** `B -> A` (`28`) + `C -> A` (`28`)!
    //    - Meanwhile Player launches `A -> B` (`28`, OR `1 Cruiser + 1 Frigate = 40`, wait then `43+12=55`, `56 < 64`). With `A` = `1 Cruiser` (`28`) + `T1` (`15`) = `43`:
    //      Player (`28`) ties Rival's `B -> A` (`28`) in space, OR if `B` sent `1 Cruiser` (`28`) and `C` sent `2 Cruisers` (`56`), Player (`40` at `A`) beats `B -> A` (`28`) in space on edge `A ↔ B`!
    //    LET'S TRACE THAT PINCER CASE!
    //    - `A` (`player`, T1 `15`, `['cruiser', 'frigate']` = `40` -> total defense `55`, `requiredPower = 64`).
    //    - `B` (`rival`, T1 `15`, `['cruiser']` = `28`) neighbors `A`.
    //    - `C` (`rival`, T1 `15`, `['cruiser', 'cruiser']` = `56`) neighbors `A`.
    //    - Total Rival power adjacent to `A` = `28 + 56 = 84 >= 64`!
    //    - Rival sends `B -> A` (`28`) AND `C -> A` (`56`)!
    //    - Meanwhile Player sends `A -> B` (`40`)!
    //    - On edge `A ↔ B`: **Player (`40`) intercepts Rival's `B -> A` (`28`)** -> Player WINS the intercept (`survivingAttackers` continue to `B` and capture `B`!), while `C -> A` (`56`) fights `A` (`15`)!
    //    AND we can ALSO test **Live Tactical RTS intercept** on the 2-node duel where Rival (`40`) vs Player (`36`) intercepts in deep space and Player wins tactically!

    const pincerConfig = {
      ...DEFAULT_STRATEGIC_CONFIG,
      startingAlloy: 0,
      startingRivalAlloy: 0,
      startingChronoCharge: 20,
      nodes: [
        {
          id: 'hegemony_home',
          name: 'Hegemony Prime',
          owner: 'player' as const,
          isHomeworld: true,
          defenseTier: 1 as const,
          alloyIncome: 0,
          chronoIncome: 0,
          initialFleet: ['cruiser', 'frigate'] as ('cruiser' | 'frigate')[],
          neighbors: ['rival_west', 'rival_east'],
        },
        {
          id: 'rival_west',
          name: 'West Bastion',
          owner: 'rival' as const,
          isHomeworld: false,
          defenseTier: 1 as const,
          alloyIncome: 0,
          chronoIncome: 0,
          initialFleet: ['cruiser'] as ('cruiser')[],
          neighbors: ['hegemony_home'],
        },
        {
          id: 'rival_east',
          name: 'East Bastion',
          owner: 'rival' as const,
          isHomeworld: true,
          defenseTier: 1 as const,
          alloyIncome: 0,
          chronoIncome: 0,
          initialFleet: ['cruiser', 'cruiser'] as ('cruiser')[],
          neighbors: ['hegemony_home'],
        },
      ],
    };

    const game = createStrategicGame({ seed: 101, config: pincerConfig });
    const playerFleet = game.getPresentState().nodes['hegemony_home']!.fleet;
    expect(
      game.dispatchFleet(
        'hegemony_home',
        'rival_west',
        playerFleet.map((u) => u.id),
      ).ok,
    ).toBe(true);

    game.advanceTurn();
    const turn1Battles = game.getTurnRecord(1)!.battles;

    // First battle on Turn 1 must be the Deep Space Intercept on hegemony_home <-> rival_west!
    const intercept = turn1Battles[0]!;
    expect(intercept.isIntercept).toBe(true);
    expect(intercept.interceptEdge).toEqual(['hegemony_home', 'rival_west']);
    expect(intercept.defenderStaticPower).toBe(0);
    expect(intercept.winner).toBe('player');
    expect(intercept.ownershipFlipped).toBe(false);

    // Surviving player ships from the intercept continued onward and captured rival_west!
    const assaultWest = turn1Battles.find(
      (b) => !b.isIntercept && b.nodeId === 'rival_west',
    );
    expect(assaultWest).toBeDefined();
    expect(assaultWest!.winner).toBe('player');
    expect(game.getPresentState().nodes['rival_west']!.owner).toBe('player');
  });

  it('lets a stronger Rival fleet win a head-on intercept in space and continue onto the player node', () => {
    // Player sends 1 Cruiser (28) from hegemony_home (T1 15 + 28 = 43) -> rival_outpost;
    // Rival has 2 Cruisers (56 >= 43 * 1.15 = 50) -> attacks hegemony_home!
    const config = makeTwoNodeDuelConfig(['cruiser'], ['cruiser', 'cruiser'], 1, 1);
    const game = createStrategicGame({ seed: 202, config });
    const cruiser = game.getPresentState().nodes['hegemony_home']!.fleet[0]!;
    expect(
      game.dispatchFleet('hegemony_home', 'rival_outpost', [cruiser.id]).ok,
    ).toBe(true);

    game.advanceTurn();
    const battles = game.getTurnRecord(1)!.battles;
    const intercept = battles[0]!;
    expect(intercept.isIntercept).toBe(true);
    expect(intercept.winner).toBe('rival');
    expect(intercept.survivingAttackers).toEqual([]);

    // Player's wiped fleet never reached rival_outpost!
    expect(
      battles.some((b) => !b.isIntercept && b.nodeId === 'rival_outpost'),
    ).toBe(false);
    expect(game.getPresentState().nodes['rival_outpost']!.owner).toBe('rival');

    // Rival's surviving cruisers continued to hegemony_home and captured it!
    expect(
      battles.some((b) => !b.isIntercept && b.nodeId === 'hegemony_home'),
    ).toBe(true);
    expect(game.getPresentState().nodes['hegemony_home']!.owner).toBe('rival');
    expect(game.getMatchStatus()).toBe('player_defeat');
  });

  it('resolves equal-power head-on intercepts as mutual destruction with zero onward attacks', () => {
    // Use defenseTierPower[1] = 15: Player has 2 Cruisers (56) + 1 Frigate (12) = 68;
    // Actually make Rival start with 1 Cruiser (28) and defenseTierPower[1] = 0 in custom test so Rival attacks!
    const equalConfig = {
      ...makeTwoNodeDuelConfig(['cruiser'], ['cruiser'], 1, 1),
      defenseTierPower: { 1: 0, 2: 0, 3: 0, 4: 0 },
    };
    // Note: requiredPower is ceil(28 * 1.15) = 33, so 28 wouldn't auto-attack.
    // Give Player 1 Cruiser (28) and Rival 1 Cruiser + 1 Frigate? No, equal power!
    // Give Rival 1 Cruiser (28) and make defenseTierPower 0, and wait: we want Rival to attack with 28 against 28?
    // If Player had 2 Frigates (24) at A, Rival at B has 2 Frigates (24) -> 24 < ceil(24*1.15)=28.
    // Instead, test equal-power pincer: A has 1 Frigate (12, T1=0 -> req=16), B has 1 Cruiser (28) -> wait.
    // Or test mutual wipe via tactical intercept! Look: in tactical combat, mutual wipe leaves 0 survivors on both sides,
    // AND we can test `resolveBattleStub({ isIntercept: true, ... })` directly in addition to tactical mutual wipe!
    const game = createStrategicGame({ seed: 303, config: equalConfig });
    expect(game.getPresentState().turn).toBe(1);

    // Also test a 3-node case where Rival's B (28) + C (28) pincer A (28, T1=0 => req=33) and Player sends A -> B (28)!
    const pincerEqual = {
      ...DEFAULT_STRATEGIC_CONFIG,
      startingAlloy: 0,
      startingRivalAlloy: 0,
      defenseTierPower: { 1: 0, 2: 0, 3: 0, 4: 0 },
      nodes: [
        {
          id: 'hegemony_home',
          name: 'Hegemony Prime',
          owner: 'player' as const,
          isHomeworld: true,
          defenseTier: 1 as const,
          alloyIncome: 0,
          chronoIncome: 0,
          initialFleet: ['cruiser'] as ('cruiser')[],
          neighbors: ['rival_west', 'rival_east'],
        },
        {
          id: 'rival_west',
          name: 'West Bastion',
          owner: 'rival' as const,
          isHomeworld: false,
          defenseTier: 1 as const,
          alloyIncome: 0,
          chronoIncome: 0,
          initialFleet: ['cruiser'] as ('cruiser')[],
          neighbors: ['hegemony_home'],
        },
        {
          id: 'rival_east',
          name: 'East Bastion',
          owner: 'rival' as const,
          isHomeworld: true,
          defenseTier: 1 as const,
          alloyIncome: 0,
          chronoIncome: 0,
          initialFleet: ['cruiser'] as ('cruiser')[],
          neighbors: ['hegemony_home'],
        },
      ],
    };

    const eqGame = createStrategicGame({ seed: 304, config: pincerEqual });
    const pUnit = eqGame.getPresentState().nodes['hegemony_home']!.fleet[0]!;
    eqGame.dispatchFleet('hegemony_home', 'rival_west', [pUnit.id]);
    eqGame.advanceTurn();

    const battles = eqGame.getTurnRecord(1)!.battles;
    const intercept = battles.find((b) => b.isIntercept)!;
    expect(intercept).toBeDefined();
    expect(intercept.attackerPower).toBe(28);
    expect(intercept.defenderFleetPower).toBe(28);
    expect(intercept.survivingAttackers).toEqual([]);
    expect(intercept.survivingDefenders).toEqual([]);
    // Neither fleet continued across the hegemony_home <-> rival_west edge!
    expect(
      battles.some((b) => !b.isIntercept && b.nodeId === 'rival_west'),
    ).toBe(false);
    expect(eqGame.getPresentState().nodes['rival_west']!.owner).toBe('rival');
  });

  it('pauses on Deep Space Intercept with 0 turrets and feeds live tactical survivors into onward assault', () => {
    // Player sends 1 Cruiser + 1 Frigate (40) from hegemony_home (T1 15 + 40 = 55) -> rival_outpost;
    // Rival has 2 Cruisers + 1 Frigate (68 >= ceil(55*1.15)=64) -> attacks hegemony_home!
    // In open space (0 turrets), Player microes Cruiser + Frigate or wins? Wait: give Player 2 Cruisers (56) vs Rival 2 Cruisers + 1 Frigate (68) -> no, T1 15 + 56 = 71, 68 < 82.
    // Give Player 1 Cruiser (28) + 2 Frigates (24) = 52 (T1 15 + 52 = 67 -> req = 78), Rival has 1 Dreadnought (60) + 1 Frigate (12) + 1 Frigate (12) = 84 (>= 78)!
    // Wait: let's test Tactical Intercept with Player winning in RTS!
    // In RTS: 3 Player Light Corvettes + 1 Heavy Cruiser (`units.json`: 360 + 270 = 630 HP) easily beat 5 Rival Light Corvettes (450 HP) or 1 Heavy Cruiser + 2 Corvettes?
    // Even better: 2 Player Cruisers (56 power, 720 HP) vs 1 Rival Dreadnought (60 power, 640 HP) + 1 Frigate (12 power, 90 HP) = 72 power (`72 >= ceil((15+56)*1.15)=82`? No, 2 Cruisers + 0? Still 71*1.15=82).
    // With 3-node pincer, Player (2 Cruisers = 56, 720 HP) intercepts Rival's `rival_west` (1 Cruiser = 28, 360 HP), easily wins in RTS with 2 Cruisers intact, and then continues onto `rival_west`!
    const tacticalInterceptConfig = {
      ...DEFAULT_STRATEGIC_CONFIG,
      startingAlloy: 0,
      startingRivalAlloy: 0,
      nodes: [
        {
          id: 'hegemony_home',
          name: 'Hegemony Prime',
          owner: 'player' as const,
          isHomeworld: true,
          defenseTier: 1 as const,
          alloyIncome: 0,
          chronoIncome: 0,
          initialFleet: ['cruiser', 'cruiser'] as ('cruiser')[],
          neighbors: ['rival_west', 'rival_east'],
        },
        {
          id: 'rival_west',
          name: 'West Bastion',
          owner: 'rival' as const,
          isHomeworld: false,
          defenseTier: 1 as const,
          alloyIncome: 0,
          chronoIncome: 0,
          initialFleet: ['cruiser'] as ('cruiser')[],
          neighbors: ['hegemony_home'],
        },
        {
          id: 'rival_east',
          name: 'East Bastion',
          owner: 'rival' as const,
          isHomeworld: true,
          defenseTier: 1 as const,
          alloyIncome: 0,
          chronoIncome: 0,
          initialFleet: ['dreadnought'] as ('dreadnought')[],
          neighbors: ['hegemony_home'],
        },
      ],
    };

    const game = createStrategicGame({ seed: 404, config: tacticalInterceptConfig });
    const pFleet = game.getPresentState().nodes['hegemony_home']!.fleet;
    game.dispatchFleet(
      'hegemony_home',
      'rival_west',
      pFleet.map((u) => u.id),
    );

    const step1 = game.beginTurnResolution();
    expect(step1.ok).toBe(true);
    if (!step1.ok || step1.status !== 'awaiting_battle') {
      throw new Error('Expected awaiting_battle for Deep Space Intercept');
    }

    expect(step1.battle.isIntercept).toBe(true);
    expect(step1.battle.interceptEdge).toEqual(['hegemony_home', 'rival_west']);
    expect(step1.battle.defenderStaticPower).toBe(0);

    // Tactical record must have 0 static defense turrets!
    const tRecord = buildPresentTacticalBattleRecord(step1.battle);
    const allSpecs = [
      ...tRecord.originalDeployment.player,
      ...tRecord.originalDeployment.enemy,
    ];
    expect(allSpecs.some((s) => s.archetype === 'defense_turret')).toBe(false);

    const tState = initTacticalBattle(tRecord);
    issuePlayerOrder(tState, {
      type: 'attack_move',
      unitIds: tState.units.filter((u) => u.team === 'player').map((u) => u.id),
      target: { x: 760, y: 270 },
    });
    runTacticalTicks(tState, 3600);
    expect(tState.status).toBe('finished');
    expect(tState.outcome!.winner).toBe('player');

    const step2 = game.resolvePendingTurnBattle(
      buildPresentTacticalOutcomeOverride(step1.battle, tState.outcome!),
    );
    expect(step2.ok).toBe(true);
    if (!step2.ok || step2.status !== 'awaiting_battle') {
      throw new Error('Expected awaiting_battle at hegemony_home from rival_east');
    }
    expect(step2.battle.isIntercept).toBeUndefined();
    expect(step2.battle.nodeId).toBe('hegemony_home');

    // Auto-resolve hegemony_home defense -> next awaiting battle is Player's onward assault at rival_west!
    const step3 = game.resolvePendingTurnBattle();
    expect(step3.ok).toBe(true);
    if (!step3.ok || step3.status !== 'awaiting_battle') {
      throw new Error('Expected onward planetary assault battle at rival_west');
    }
    expect(step3.battle.isIntercept).toBeUndefined();
    expect(step3.battle.nodeId).toBe('rival_west');
    expect(step3.battle.attackerUnits.map((u) => u.id).sort()).toEqual(
      [...tState.outcome!.survivingPlayerUnitIds].sort(),
    );
  });

  it('prevents Rival AI from telepathically peeking at freshly dispatched Turn 1 fleets', () => {
    // Player has T1 (15) + 1 Cruiser (28) = 43 at hegemony_home and dispatches Cruiser to neutral_north on Turn 1.
    // Rival at rival_outpost has 1 Cruiser (28):
    // - 28 >= ceil(15 * 1.15) = 18 (would snipe an empty hegemony_home!)
    // - 28 < ceil(43 * 1.15) = 50 (must NOT attack on Turn 1 while Cruiser was visibly stationed there!)
    const peekConfig = {
      ...DEFAULT_STRATEGIC_CONFIG,
      startingAlloy: 0,
      startingRivalAlloy: 0,
      nodes: [
        {
          id: 'hegemony_home',
          name: 'Hegemony Prime',
          owner: 'player' as const,
          isHomeworld: true,
          defenseTier: 1 as const,
          alloyIncome: 0,
          chronoIncome: 0,
          initialFleet: ['cruiser'] as ('cruiser')[],
          neighbors: ['neutral_north', 'rival_outpost'],
        },
        {
          id: 'neutral_north',
          name: 'North Relay',
          owner: 'neutral' as const,
          defenseTier: 1 as const,
          alloyIncome: 0,
          chronoIncome: 0,
          initialFleet: [] as ('militia')[],
          neighbors: ['hegemony_home'],
        },
        {
          id: 'rival_outpost',
          name: 'Rival Outpost',
          owner: 'rival' as const,
          isHomeworld: true,
          defenseTier: 1 as const,
          alloyIncome: 0,
          chronoIncome: 0,
          initialFleet: ['cruiser'] as ('cruiser')[],
          neighbors: ['hegemony_home'],
        },
      ],
    };

    const game = createStrategicGame({ seed: 505, config: peekConfig });
    const cruiser = game.getPresentState().nodes['hegemony_home']!.fleet[0]!;
    expect(
      game.dispatchFleet('hegemony_home', 'neutral_north', [cruiser.id]).ok,
    ).toBe(true);

    // Turn 1 resolves: Rival MUST NOT telepathically snipe hegemony_home on Turn 1!
    game.advanceTurn();
    expect(game.getPresentState().nodes['hegemony_home']!.owner).toBe('player');
    expect(
      game
        .getTurnRecord(1)!
        .battles.some((b) => b.nodeId === 'hegemony_home'),
    ).toBe(false);

    // On Turn 2, hegemony_home IS genuinely empty, so NOW Rival attacks!
    game.advanceTurn();
    expect(
      game
        .getTurnRecord(2)!
        .battles.some((b) => b.nodeId === 'hegemony_home'),
    ).toBe(true);
    expect(game.getPresentState().nodes['hegemony_home']!.owner).toBe('rival');
  });
});
