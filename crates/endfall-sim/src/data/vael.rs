//! The Expedition (sim race `vael`; the Vael before the re-theme): the Data center, Bots that build, Sellswords and
//! Bruisers from the Recruiting post, Drones and Buggies from the Factory, Androids and Rovers from the Portal. No shields
//! (the mechanism stays, as data) and every ground unit walks. Keys never change; the names are display strings only.
//!
//! Energy and the grid (PRD: the Expedition runs on energy, Nov 14), the Kingdom's economy in the Expedition's colors:
//! it spends energy where the Kingdom spends gold (the same number in the one cost slot: its Bots dig thorium, which
//! the Data center's small reactor turns into energy; its Wind turbines pay energy by themselves, five a Data center, as
//! the Market pays gold), and its machines and its mercenaries draw on the grid while they exist, as the Kingdom's units
//! take population (its buildings drew grid too until Nov 14): the Data center and its Substations give grid, up to
//! `GRID_MAX`. "Energy builds things; the grid keeps them running." The Lab unlocks the Uplink and the Portal (where the
//! Android, a slow and expensive elite machine, is made; one a side until Dec 8, and it needed an Uplink until Nov 27). Its
//! buildings go up inside a Data center's area; its machines move faster with the signal, which a Data center gives in
//! its area and an Uplink across the whole map (data/radio.rs).
//!
//! No armor on its units (Nov 14: deadly but fragile) and no armor research: Energy efficiency instead. A unit that had
//! base armor `a` has its hp raised to about hp x d / (d - a), averaged over the Kingdom's main damage values d (the
//! Guard's 7, the Archer's 16, the Rider's 10, the Knight's 38, the Cannon's 85): x1.077 for armor 1, x1.306 for 3
//! (`no_expedition_unit_has_armor_and_its_hp_carries_what_armor_did`).

use super::*;

pub const VAEL: Faction = Faction {
    key: "vael",
    name: "Expedition",
    hq: BldgKind::Conflux,
    worker: UnitKind::Lumen,
    // The basic page holds what can be built from the start, the Data center first (a new base, Stelian, Nov 14), then
    // the Recruiting post (the Expedition's barracks); the advanced page what needs it, so it appears once the
    // Recruiting post stands.
    // (the Sentry mast basic since the arc, Nov 13: the early Expedition is mercenaries and masts)
    build_basic: &[
        BldgKind::Conflux,
        BldgKind::Siphon,
        BldgKind::Substation,
        BldgKind::Ward,
    ],
    // (the Wind turbines once a Recruiting post stands, as the Kingdom's Market once its Barracks does)
    build_advanced: &[
        BldgKind::Kiln,
        BldgKind::Loom,
        BldgKind::Spire,
        BldgKind::Uplink,
        BldgKind::Eclipse,
    ],
    supply: BldgKind::Substation,
    market: Some(BldgKind::Spire),
    money: "energy",
    ore: "thorium",
    sounds: ["lance", "slam", "lance", "blade"],
    repairs: true,
    grid: true,
    start_workers: 4, // (TUNING)
    duty_buildings: &[(BldgKind::Siphon, 1), (BldgKind::Kiln, 1)],
    duty_units: &[(UnitKind::Prism, 1), (UnitKind::Shrike, 1)],
    ai: AiScript {
        rax: BldgKind::Siphon,
        tech: BldgKind::Loom,
        tech_before_line: true,
        tech2: Some(BldgKind::Eclipse),
        tower: BldgKind::Ward,
        relay: Some(BldgKind::Uplink),
        air: BldgKind::Kiln,
        heavy: None,
        basic: UnitKind::Prism,
        // (the Android, from the Portal: its hired guns are melee since the rework; its Drones, mixed in, hit the air too)
        anti_air: UnitKind::Umbra,
        heavy_anti_air: None,
        // (its Buggies hit the air too since Nov 18: counted in its answer to flyers, not trained for it)
        also_anti_air: &[UnitKind::Scythe],
        // (a Bruiser per four Sellswords once the Lab stands, the melee line's heavy front; a Buggy per four from the
        // Factory once the Lab stands, between its Drones (a Drone per four between its Buggies until Nov 27, when the
        // Drone became the Factory's first machine); from the Portal an Android per three from 5:00
        // and a Rover per four, the Android first (Nov 13: with the Rover first, Rovers lost one by one were made again
        // and again, and the Android never came))
        mix: &[
            (UnitKind::Bruiser, 4, 0.0),
            (UnitKind::Monolith, 4, 0.0),
            (UnitKind::Scythe, 4, 0.0),
            (UnitKind::Umbra, 3, 300.0),
        ],
        dive: Some(UnitKind::Shrike),
        // (the Factory's first machine since Nov 27, the Buggy's before)
        raider: UnitKind::Shrike,
        scout: None,
        wave_scale: 0.6,
        tech_from: 300.0,
        // (its Factory half a minute sooner: its Rovers and Drones come from there)
        air_lead: 30.0,
        // (three more Sentry masts by 6:30: its defense while it goes for the Portal)
        towers_more: &[],
    },
};

/// The Bot: the Expedition's worker.
pub(super) const LUMEN: UnitDef = UnitDef {
    key: "lumen",
    name: "Bot",
    living: false,
    cost: [50, 0],
    hp: 40.0,
    speed: 87.0, // (100 before the economy's second round: calmer trips)
    sight: 7.0,
    r: 9.0,
    build: 18.0, // (12 before: the ramp comes from time, every worker an investment)
    supply: 1, // (grid: 2 before the grid was halved, Nov 14; a Villager's place, as every machine's draw per place)
    // (since Nov 14 a Bot mine pays as a Villager mine from the start: six with 9 a trip, a little quicker inside, 7.2 s
    // to the Villager's 7.5, 54 in 7.2 s for 56 in 7.5; 96% before, and 80% with five before Nov 13)
    mine_cap: 6,
    mine_load: 9, // (13 before Nov 13: cut in step with the Villager's, for gold that is scarce for a person too)
    mine_time: 7.2,
    worker: true,
    weapon: Some(Weapon {
        range: 0.6,
        dmg: 4.0,
        melee: true,
        ..W
    }),
    ..UNIT
};
/// The Buggy: a fast vehicle with a light gun, from the Factory once a Lab stands (Nov 27: the Drone's old step; the
/// early machine before), the Expedition's unit that catches raiders at its Bots (the arc, Nov 13).
pub(super) const SCYTHE: UnitDef = UnitDef {
    key: "scythe",
    name: "Buggy",
    living: false,
    cost: [80, 0],
    supply: 1, // (grid: 4 before the grid was halved, Nov 14, then 1 by Stelian's list, not 2: a light machine)
    hp: 118.0, // (110 and armor 1 before Nov 14: no armor, its hp carries it: the module's note on armor)
    speed: 135.0,
    sight: 9.0,
    r: 12.0,
    build: 24.0,
    req: Some(BldgKind::Loom), // (Nov 27: the Drone first, the Buggy with the Lab)
    weapon: Some(Weapon {
        range: 4.0,
        dmg: 10.0,
        dmg_air: 10.0, // (none until Nov 18: every direct-fire ranged weapon hits flyers, GAMEPLAY.md)
        cd: 0.8,
        proj: Some(ProjKind::Bolt),
        up_dmg: 1.0,
        ..W
    }),
    ..UNIT
};
/// The Sellsword: a hired local with a light sword, the Expedition's melee line (ground only). One grid (a hired place
/// before Nov 14: its quarters and contract upkeep). Against the Guard (the formula sheet): about twice the Guard for
/// twice its price, a little less for the money (Lanchester 0.15 to the Guard's 0.16, which also braces).
pub(super) const PRISM: UnitDef = UnitDef {
    key: "prism",
    name: "Sellsword",
    living: true,
    cost: [100, 0],
    supply: 1, // (grid: a hired place before Nov 14; 2 before the grid was halved)
    hp: 108.0, // (110 before Nov 13: the Kingdom's Guards and Archers on par at equal gold; 100 and armor 1 before Nov 14)
    speed: 92.0,
    sight: 8.0,
    r: 11.0,
    build: 24.0,
    bio: true,
    weapon: Some(Weapon {
        range: 0.8,
        dmg: 12.0,
        cd: 0.9,
        melee: true,
        up_dmg: 1.0,
        ..W
    }),
    ..UNIT
};
/// A healer: in the tables (the mend rules keep their tests), trained nowhere since the re-theme.
pub(super) const HALO: UnitDef = UnitDef {
    key: "halo",
    name: "Medic",
    living: true,
    cost: [100, 0],
    hp: 60.0,
    speed: 110.0,
    sight: 10.0,
    build: 20.0,
    heal: 6.0,
    mend: true,
    req: Some(BldgKind::Loom),
    supply: 1, // (a hired local: one grid)
    bio: true, // (a person, no machine: Energy efficiency leaves its price)
    ..UNIT
};
/// The Android: the Expedition's elite, from its Portal (the balance pass): a machine, slow and expensive to make
/// (the formula sheet's least efficient unit for its price, by design), tough and long-ranged, hitting the ground and the air at its old
/// fire rate (a shot a second instead made no difference the lab could see); never hidden.
pub(super) const UMBRA: UnitDef = UnitDef {
    key: "umbra",
    name: "Android",
    living: false,
    cost: [525, 0], // (250 before Nov 13: an elite, about four Sellswords' hp and damage; armies of them stay small)
    supply: 5,      // (grid: 10 before the grid was halved, Nov 14)
    hp: 575.0, // (220 before Nov 13; 440 and armor 3 before Nov 14: the module's note on armor)
    speed: 90.0,
    sight: 9.0,
    r: 10.0,
    build: 60.0, // (45.0 s before the economy pass: a bet in time as well as gold)
    weapon: Some(Weapon {
        range: 8.0,
        dmg: 63.0, // (30 before Nov 13)
        dmg_air: 50.0,
        cd: 1.2,
        proj: Some(ProjKind::Bolt),
        up_dmg: 3.0,
        ..W
    }),
    ..UNIT
};
/// The Rover: a rocket launcher, the Expedition's artillery, through the Portal beside the Android (the arc, Nov 13):
/// it fires on the move, splashes, and outranges the towers, but sees no farther than any unit: it needs spotters. A
/// heavy salvo, slow to reload (PRD: the Expedition runs on energy, Nov 14: about 100 every 3.5 s; 120 since the
/// commit-at-tier check), priced above the Android.
pub(super) const MONOLITH: UnitDef = UnitDef {
    key: "monolith",
    name: "Rover",
    living: false,
    cost: [550, 0], // (240 before Nov 13: siege that crushes a mass, dear and few; 380 before Nov 14, under the Android)
    supply: 6,      // (grid: 12 before the grid was halved, Nov 14)
    hp: 388.0, // (220 before Nov 13; 360 and armor 1 before Nov 14: the module's note on armor)
    speed: 58.0,
    sight: 9.0,
    r: 15.0,
    build: 52.0, // (40.0 s before the economy pass: a bet in time as well as gold)
    weapon: Some(Weapon {
        range: 12.0, // (11 for a day, Nov 13; 12 again since: it out-ranges the Cannon, its answer to entrenched siege)
        min_range: 3.0,
        dmg: 120.0, // (45 before Nov 13, 70 every 2.5 s before Nov 14, 100 until the commit-at-tier check of Nov 14 found
        // the Expedition's top tier its weakest layer, against the steady player and the greedy one)
        cd: 3.5,
        proj: Some(ProjKind::Missile),
        up_dmg: 4.0,
        splash: 0.6,
        splash_r: 54.0,
        ..W
    }),
    ..UNIT
};
/// The Drone: a small, fast attack drone for swarms (the arc, Nov 13): fragile and weak alone, the fastest unit in the
/// game, a short camera's sight (it spots for the Rovers by flying ahead of them), the ground and the air. The
/// Factory's first machine, no Lab needed (Nov 27: the Buggy's old step; Lab-gated before).
pub(super) const SHRIKE: UnitDef = UnitDef {
    key: "shrike",
    name: "Drone",
    living: false,
    cost: [65, 0],
    supply: 1, // (grid: the smallest a machine takes; 2 before the grid was halved, Nov 14)
    hp: 40.0,
    speed: 192.0, // (6 tiles a second, 7.8 with the signal)
    sight: 7.0,
    r: 9.0,
    build: 12.0,
    air: true,
    mv: Move::Fly,
    weapon: Some(Weapon {
        range: 3.0,
        dmg: 4.0, // (6 until Nov 18, Stelian: 12 a second for 65 was the most damage per gold in the game; now 8)
        dmg_air: 4.0,
        cd: 0.5,
        proj: Some(ProjKind::Bolt),
        up_dmg: 1.0,
        ..W
    }),
    ..UNIT
};
/// The Bruiser: a hired local with a big shield and an axe, the Expedition's tough melee front line (the Recruiting
/// post's, once a Lab stands; ground only). Two grid (two hired places before Nov 14). Against the Knight (the formula
/// sheet): the same price, more hull, less damage and far slower: it holds the line rather than runs it down.
pub(super) const BRUISER: UnitDef = UnitDef {
    key: "bruiser",
    name: "Bruiser",
    living: true,
    cost: [225, 0],
    supply: 2, // (grid: 4 before the grid was halved, Nov 14)
    hp: 418.0, // (320 and armor 3 before Nov 14: the module's note on armor)
    speed: 78.0,
    sight: 8.0,
    r: 13.0,
    build: 40.0,
    req: Some(BldgKind::Loom),
    bio: true,
    weapon: Some(Weapon {
        range: 0.9,
        dmg: 22.0,
        cd: 1.2,
        melee: true,
        up_dmg: 3.0,
        ..W
    }),
    ..UNIT
};

pub(super) const CONFLUX: BldgDef = BldgDef {
    key: "conflux",
    name: "Data center",
    short: "Data center",
    // (400 before Nov 15, as the Castle: the counterweight to coverage placement and the Kingdom's reserve rule, Medium's
    // Kingdom against the Expedition back in band on 96 and 128)
    cost: [350, 0],
    w: 4,
    h: 4,
    hp: 1400.0,
    armor: 2.0,
    // (grid: 55 from Nov 14, about the places its first two Recruiting posts gave its mercenaries before
    // (60 had the Expedition ahead on 96x96, the lab); halved with every grid number the same day (28), then 22 once
    // buildings drew no grid. Medium Kingdom vs Expedition over 60 seeds, 96x96 / 128x128, with the AI styles: 20
    // gave 44% / 66%, 22 37% / 58%, 24 38% / 58%; 28 had given 35% on 96x96 before the styles)
    supply: 12, // (22 until Dec 6, 2026: more grid comes from Substations)
    build: 80.0,
    sight: 10.0,
    trains: &[UnitKind::Lumen],
    dropoff: true,
    hq: true,
    ..BLDG
};
/// The Wind turbine: energy by itself, `TURBINE_RATE` a second, five a Data center (`per_hq`); the Expedition's Market
/// in several weak turbines (PRD: the Expedition runs on energy, Nov 14). Its price pays back in about four minutes. It
/// gives no grid (the Power source before Nov 14: +20 for 100; the Substation took that role).
pub(super) const SPIRE: BldgDef = BldgDef {
    key: "spire",
    name: "Wind turbine",
    short: "Turbine",
    cost: [18, 0],
    hp: 200.0,
    build: 20.0,
    sight: 6.0,
    pays: TURBINE_RATE,
    per_hq: 5,
    req: Some(BldgKind::Siphon),
    ..BLDG
};
/// The Substation: +15 grid, the Expedition's Cottage (the Wind turbine's role and numbers before Nov 14).
pub(super) const SUBSTATION: BldgDef = BldgDef {
    key: "substation",
    name: "Substation",
    cost: [100, 0],
    hp: 400.0,
    supply: 15, // (10 until Dec 6, 2026: each Substation supports more units)
    build: 25.0,
    sight: 6.0,
    ..BLDG
};
/// The Recruiting post: Sellswords, and Bruisers once a Lab stands; the Expedition's barracks, built anywhere and as
/// many as it likes. Locals sign on there for the Expedition's pay (in the sim they cost energy like everything else,
/// and draw on the grid; the hired places it gave before Nov 14 are gone).
pub(super) const SIPHON: BldgDef = BldgDef {
    key: "siphon",
    name: "Recruiting post",
    short: "Recruiting",
    cost: [150, 0],
    hp: 600.0,
    build: 40.0,
    sight: 7.0,
    trains: &[UnitKind::Prism, UnitKind::Bruiser],
    ..BLDG
};
/// The Factory: Drones, and Buggies once a Lab stands (the other way round until Nov 27).
pub(super) const KILN: BldgDef = BldgDef {
    key: "kiln",
    name: "Factory",
    cost: [120, 0],
    w: 3,
    h: 3,
    hp: 800.0,
    build: 45.0,
    sight: 7.0,
    trains: &[UnitKind::Shrike, UnitKind::Scythe],
    req: Some(BldgKind::Siphon),
    ..BLDG
};
pub(super) const LOOM: BldgDef = BldgDef {
    key: "loom",
    name: "Lab",
    cost: [200, 0], // (120 before the economy pass, Nov 13: a bet between units and construction)
    hp: 800.0,
    build: 45.0,
    sight: 7.0,
    req: Some(BldgKind::Siphon),
    // (the Expedition's research: its weapons, and its machines' price (Energy efficiency, in place of Armor and
    // Better drills since Nov 14))
    researches: &[Upgrade::Weapons, Upgrade::EnergyEfficiency],
    ..BLDG
};
/// The Sentry mast: guns on a mast, the Expedition's early defense (the Watchtower's counterpart; no range since the
/// rework).
pub(super) const WARD: BldgDef = BldgDef {
    key: "ward",
    name: "Sentry mast",
    short: "Sentry mast",
    cost: [125, 0], // (65 before the economy pass, Nov 13: a bet between units and construction)
    hp: 220.0,
    armor: 0.0,
    build: 13.0,
    sight: 9.0,
    weapon: Some(Weapon {
        range: 8.0,
        dmg: 20.0,
        dmg_air: 28.0,
        cd: 1.2,
        proj: Some(ProjKind::Bolt),
        up_dmg: 2.0,
        ..W
    }),
    ..BLDG
};
/// The Portal (once a Lab stands): Androids and Rovers. As many as a side builds since Dec 8 (Stelian; one a side,
/// `BldgDef::single`, before). (It drew grid while it stood until Nov 14: only units draw grid since. It needed an Uplink,
/// and trained only while one stood, until Nov 27: Stelian.)
pub(super) const ECLIPSE: BldgDef = BldgDef {
    key: "eclipse",
    name: "Portal",
    cost: [350, 0], // (150 before the economy pass, Nov 13: one a player, the big bet)
    hp: 1000.0,
    armor: 2.0,
    build: 60.0, // (45.0 s before the economy pass: a bet in time as well as gold)
    sight: 7.0,
    req: Some(BldgKind::Loom),
    // (the gate's machines: the Android and the Rover, one queue)
    trains: &[UnitKind::Umbra, UnitKind::Monolith],
    ..BLDG
};
/// The Uplink: a large dish that gives its side's machines the signal across the whole map (the Data center's small
/// receiver reaches only its area; data/radio.rs), unarmed, once a Lab stands. It places nothing: buildings go up only
/// near a Data center (since Nov 27; it extended placement as far as its 54-tile coverage before, and unlocked the
/// Portal). 3x3 (a wide, squat dish). 275 gold: what the Uplink and the satellite it once needed cost together
/// (Stelian, Nov 13: one dish, no satellite).
pub(super) const UPLINK: BldgDef = BldgDef {
    key: "uplink",
    name: "Uplink",
    cost: [275, 0], // (125 before the economy pass, then 150 with a 100-gold satellite before it, Nov 13)
    w: 3,
    h: 3,
    hp: 750.0,
    armor: 2.0,
    build: 40.0,
    sight: 8.0,
    req: Some(BldgKind::Loom),
    ..BLDG
};
