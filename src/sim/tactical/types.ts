export type TacticalArchetypeId =
  | 'light_corvette'
  | 'heavy_cruiser'
  | 'dreadnought'
  | 'strike_raider'
  | 'pulse_interceptor'
  | 'phase_cruiser'
  | 'defense_turret';

export type UnitShape = 'triangle' | 'rectangle' | 'square' | 'diamond';

export type TeamId = 'player' | 'enemy';

export type UnitOrigin = 'original' | 'injected';

export type EntryEdge = 'left' | 'right' | 'top' | 'bottom';

export interface Vec2 {
  x: number;
  y: number;
}

export interface UnitArchetypeDef {
  id: TacticalArchetypeId;
  name: string;
  maxHp: number;
  /** World units per second. Zero for static structures. */
  speed: number;
  radius: number;
  range: number;
  damage: number;
  /** Fixed simulation ticks between shots. */
  fireCooldownTicks: number;
  shape: UnitShape;
  isStatic: boolean;
}

export interface DeployedUnitSpec {
  id: string;
  archetype: TacticalArchetypeId;
  x: number;
  y: number;
  facing?: number;
  unmoored?: boolean;
}

export interface InjectedUnitSpec {
  id: string;
  archetype: TacticalArchetypeId;
  /** Optional coordinate along the entry edge; if omitted, units are spaced evenly. */
  y?: number;
  /** Map edge where future reinforcements arrive at t = 0. Defaults to 'left'. */
  entryEdge?: EntryEdge;
  unmoored?: boolean;
}

export interface BattleRecord {
  id: string;
  label: string;
  seed?: number;
  defenderTeam?: TeamId;
  mapWidth: number;
  mapHeight: number;
  originalDeployment: {
    player: DeployedUnitSpec[];
    enemy: DeployedUnitSpec[];
  };
  injectedUnits?: InjectedUnitSpec[];
}

/** Alias to avoid symbol collisions when re-exporting alongside strategic BattleRecord. */
export type TacticalBattleRecord = BattleRecord;

export type UnitOrder =
  | { type: 'idle' }
  | { type: 'move'; target: Vec2 }
  | { type: 'attack_move'; target: Vec2 }
  | { type: 'attack_target'; targetUnitId: string };

export type PlayerOrder =
  | { type: 'move'; unitIds: readonly string[]; target: Vec2 }
  | { type: 'attack_move'; unitIds: readonly string[]; target: Vec2 }
  | { type: 'attack_target'; unitIds: readonly string[]; targetUnitId: string };

export interface TacticalUnit {
  id: string;
  archetype: TacticalArchetypeId;
  team: TeamId;
  origin: UnitOrigin;
  x: number;
  y: number;
  facing: number;
  hp: number;
  maxHp: number;
  radius: number;
  speed: number;
  range: number;
  damage: number;
  fireCooldownTicks: number;
  cooldownTicks: number;
  shape: UnitShape;
  isStatic: boolean;
  unmoored: boolean;
  alive: boolean;
  order: UnitOrder;
}

export interface LaserBeam {
  id: number;
  shooterId: string;
  targetId: string;
  team: TeamId;
  fromX: number;
  fromY: number;
  toX: number;
  toY: number;
  ticksRemaining: number;
}

export interface BattleOutcome {
  winner: TeamId;
  survivingUnitIds: string[];
  survivingPlayerUnitIds: string[];
  survivingEnemyUnitIds: string[];
  durationTicks: number;
}

export type BattleStatus = 'running' | 'finished';

export interface TacticalState {
  battleId: string;
  label: string;
  tick: number;
  tickRate: number;
  defenderTeam: TeamId;
  mapWidth: number;
  mapHeight: number;
  rngState: number;
  nextLaserId: number;
  hasInjectedUnits: boolean;
  units: TacticalUnit[];
  activeLasers: LaserBeam[];
  status: BattleStatus;
  outcome: BattleOutcome | null;
}
