//! The AI's openings: what one AI seat plays in one game, drawn at its first turn (`World::draw_style`) from the seat's
//! own draw (`World::seat_opening`), with equal weights among the rows its people and level may play. An opening is
//! data over its level's tuning (`Diff`): the build order, when and with what its first wave leaves, its army's makeup;
//! the brain (ai/) plays every one the same way. A level without rows draws a style as before (`style_of`). The
//! opening, like the style, is never shown to the player.

use super::{BldgKind, Diff, NEVER, Style, UnitKind};

/// One opening: its name (the lab's and the tests'), the people that plays it (by its headquarters' kind), the levels
/// that may draw it (`DIFF`'s index), the style its level's draws are made in (`styled`), its numbers over the
/// level's (as that people plays it, `Diff::for_people`, before the style), and whether they hold only until its first
/// wave leaves (`until_first`: an opening proper, its level's own play after it, in the same style) or the whole game.
pub struct Opening {
    pub name: &'static str,
    pub hq: BldgKind,
    pub levels: &'static [usize],
    pub style: Style,
    pub tune: fn(Diff) -> Diff,
    pub until_first: bool,
    /// For an opening that lasts until its first wave (`until_first`): its numbers over its level's own after that wave
    /// (how it follows its opening up: the Sellswords' recall and the wave they return with), before the style.
    pub then: fn(Diff) -> Diff,
}

impl Opening {
    /// The rows people `hq` may draw at `level`, in table order (none: the level draws a style).
    pub fn eligible(hq: BldgKind, level: usize) -> Vec<&'static Opening> {
        OPENINGS
            .iter()
            .filter(|o| o.hq == hq && o.levels.contains(&level))
            .collect()
    }

    /// The rows people `hq` draws from at `level` (`eligible`, less those held out of the draw, `HELD`): a held row is
    /// still played when forced (`World::set_ai_openings`, the lab's harness) or switched to.
    pub fn drawn(hq: BldgKind, level: usize) -> Vec<&'static Opening> {
        Self::eligible(hq, level)
            .into_iter()
            .filter(|o| !HELD.contains(&(o.name, level)))
            .collect()
    }

    /// The opening a draw in [0, 1) picks among `rows`, each as likely.
    pub fn pick(rows: &[&'static Opening], u: f64) -> Option<&'static Opening> {
        if rows.is_empty() {
            return None;
        }
        let i = crate::jsmath::to_i32((u * rows.len() as f64).floor()).max(0) as usize;
        Some(rows[i.min(rows.len() - 1)])
    }

    /// Its index in `OPENINGS`.
    pub fn index(&self) -> usize {
        OPENINGS
            .iter()
            .position(|o| std::ptr::eq(o, self))
            .unwrap_or(0)
    }
}

/// Rows held out of a level's draw, by name and level (Dec 9, phase 4, the PM: no Hard game a dead draw at the player's
/// income, until the Hard Kingdom pass): Hard's Cavalry and siege (it won 0 of 11 games against Hard's Expedition in the
/// 30-seed confirm) and Hard's Castle watch (0 of 40 against Hard's Expedition once the other two were held; with healing,
/// Dec 10, 4 of 63 against the Motor pool and the Portal, the Cavalry and siege 0 of 95 against the Expedition, the
/// forced-opening matrix), and Hard's Four sellswords (13% against Hard's Kingdom; retimed Dec 10 it won 44% of its games
/// against Hard's Kingdom, but 38% against Medium, 2 of 22 against Medium's Kingdom on 128, and Hard's win over Medium on
/// 128 fell from 74% to 66% with it drawn, the 30-seed confirm). Both people keep two Hard openings.
pub const HELD: &[(&str, usize)] = &[
    ("Cavalry and siege", 2),
    ("Four sellswords", 2),
    ("Castle watch", 2),
];

const KINGDOM: BldgKind = BldgKind::Core;
const EXPEDITION: BldgKind = BldgKind::Conflux;

/// Every opening, by people and level. Easy's are gentle (its readability rules are its level's: `Diff::home_only`,
/// `one_group`, `wave_only`; no first wave before 8:00); Medium's each follow one plan to a first push in a window of
/// its own (`Diff::first` to `first_by`); Hard's Expedition presses with its Sellswords between 5:00 and 6:30, or techs:
/// its Factory first and goes with its machines between 6:30 and 8:00 (its motor pool), or to its Portal and goes between
/// 6:00 and 9:00, each from one Recruiting post (Hard's three starting posts left its army four Sellswords strong when
/// the Kingdom's first wave came), and follows it up its own way (`Opening::then`). Hard's Kingdom presses with a
/// Vanguard between 4:00 and 5:30 or an Archer company between 6:00 and 6:30, holds behind its Watchtowers and goes with
/// a Ballista between 7:00 and 9:00 (its Castle watch), or takes a second Castle at 2:30 and goes with its Cannons
/// between 8:00 and 10:00 (its cavalry and siege, the answer to a Portal).
pub static OPENINGS: &[Opening] = &[
    // Easy, the Kingdom: a small mixed company of Guards and Archers at 8:00 (the level's own), a worker more and one
    // or two of its top tier late (its style, Boom, its first wave a minute sooner than that style's own).
    Opening {
        name: "Gentle vanguard",
        hq: KINGDOM,
        levels: &[0],
        style: Style::Boom,
        tune: |d| Diff {
            first: d.first - 60.0,
            ..d
        },
        until_first: false,
        then: |d| d,
    },
    // Easy, the Kingdom: a line of Archers with a Guard in front of each two, a worker more, its first company a
    // minute later, one or two of its top tier late (its style, Boom).
    Opening {
        name: "Archer line",
        hq: KINGDOM,
        levels: &[0],
        style: Style::Boom,
        tune: |d| Diff {
            line: Some(UnitKind::Lancer),
            mix_over: &[(UnitKind::Trooper, 2, 0.0)],
            ..d
        },
        until_first: false,
        then: |d| d,
    },
    // Easy, the Expedition: hired Sellswords that wait at home, three at 8:00 (the level's own opening).
    Opening {
        name: "Home sellswords",
        hq: EXPEDITION,
        levels: &[0],
        style: Style::Timing,
        tune: |d| d,
        until_first: false,
        then: |d| d,
    },
    // Easy, the Expedition: four Sellswords at 9:30 (its style, Boom, a minute after 8:30), then a motor pool: once its
    // mid tier comes (drawn, 10:00 to 13:00, as every Easy seat's) a Buggy beside each Sellsword.
    Opening {
        name: "Late motor pool",
        hq: EXPEDITION,
        levels: &[0],
        style: Style::Boom,
        tune: |d| Diff {
            first: 510.0,
            wave: 6,
            mix_over: &[(UnitKind::Scythe, 1, 0.0)],
            ..d
        },
        until_first: false,
        then: |d| d,
    },
    // Medium, the Kingdom: one base and a company of eight Guards and Archers out from 6:00 once a look at the foe's army
    // finds it worth its level's margin over what it saw (`Diff::look_first`), else by 8:30 with what it has (fives more
    // after a winning company, as every Medium wave), its natural a minute and a half later than its level's. (Out at
    // 6:00 whatever it saw until Dec 9, the medium pass: its all-in clock ran from the game's start, and it walked into
    // the Castle watch's Barracks and tower, which now beat it in every game, the lab, 12 seeds; looking first, 7 in 10.)
    Opening {
        name: "Vanguard",
        hq: KINGDOM,
        levels: &[1],
        style: Style::Timing,
        tune: |d| Diff {
            first: 360.0,
            first_by: 510.0,
            wave: 8,
            expand_shift: d.expand_shift + 90.0,
            look_first: true,
            all_in_after: NEVER,
            ..d
        },
        until_first: true,
        then: |d| d,
    },
    // Medium, the Kingdom: an early Watchtower at home, two Barracks and its Blacksmith soon, then the Workshop and a
    // Ballista for each three Guards, its Stables later: twelve out from 8:00 once a look at the foe's army finds it worth
    // twice what it saw (`Diff::look_first`; a greedy foe's small army), else by 9:30 with what it has. (One Barracks,
    // twelve waited for with a Ballista among them until 10:00, until Dec 9, the medium pass: it went at 10:00 into the
    // foe's grown army, it won 34% of its games against Medium's Expedition and 5% against Hard, the lab, 30 seeds, and
    // lost all 24 of its games against a greedy one-base Expedition (the bot league's stelian-v1). Out from 6:30 or 7:00
    // it beat that one 79-88% of the time; from 8:00, 63%, its Ballista not waited for.)
    Opening {
        name: "Castle watch",
        hq: KINGDOM,
        levels: &[1],
        style: Style::Timing,
        tune: |d| Diff {
            towers: &[140.0, 480.0],
            rax: 2,
            tech_at: 120.0,
            air_at: 600.0,
            mix_over: &[(UnitKind::Bastion, 3, 0.0)],
            first: 480.0,
            first_by: 570.0,
            first_needs: None,
            wave_margin: 2.0,
            look_first: true,
            all_in_after: NEVER,
            wave: 12,
            ..d
        },
        until_first: true,
        then: |d| d,
    },
    // Medium, the Expedition: one Recruiting post (its second at 5:00), its Lab at 2:00 and its Factory by 3:00, a Buggy
    // beside each Sellsword, waited for (`Diff::mix_waits`), all game; its natural at its level's 7:00, not its style's
    // 5:30 (Boom): nine out with a Drone among them between 5:30 and 8:00, once worth what a look saw of the foe's army
    // by its margin and a third of what it holds (`Diff::look_first`, `foe_share`). (Until Dec 3 its natural at 5:30,
    // saved for with its factories stopped, its push out at 5:30 blind, worth 630 against the Kingdom's 675, its Factory
    // buying Drones only: it won 1 of 22 against the Kingdom, the lab, 12 seeds.)
    Opening {
        name: "Motor pool",
        hq: EXPEDITION,
        levels: &[1],
        style: Style::Boom,
        tune: |d| Diff {
            air_at: 210.0,
            tech_at: 120.0,
            mix_over: &[(UnitKind::Scythe, 1, 0.0)],
            first: 330.0,
            first_by: 480.0,
            first_needs: Some(UnitKind::Shrike),
            expand_shift: d.expand_shift + 90.0,
            mix_waits: true,
            rax: 1,
            wave: 9,
            look_first: true,
            foe_share: 0.33,
            all_in_after: NEVER,
            ..d
        },
        until_first: true,
        then: |d| Diff {
            mix_over: &[(UnitKind::Scythe, 1, 0.0)],
            mix_waits: true,
            ..d
        },
    },
    // Medium, the Expedition: a Sentry mast by its mine, its Lab early and its Portal next once five escorts stand, an
    // Android per two Sellswords and a Rover per three (its Bruisers fewer and later, its Factory later, the energy saved
    // for it), its top tier from 4:00, its natural once its home field is saturated, before its first wave (its level's
    // `Spend`, Dec 9): seven with an Android out between 7:00 and 10:00, once worth what a look saw of the foe's army by
    // its margin and a third of what it holds (`Diff::look_first`, `foe_share`). (Its natural after its first wave until
    // Dec 9, the medium pass: ten Bots and some 440 a minute until 11:00, its first wave out at 10:00 short of its count,
    // and it lost all 13 of its games against a greedy turtle (the bot league's stelian-k1), won 18% of its Expedition
    // mirrors and 4% against Hard.)
    Opening {
        name: "Portal",
        hq: EXPEDITION,
        levels: &[1],
        style: Style::Timing,
        tune: |d| Diff {
            towers: &[120.0, 480.0],
            tech_at: 150.0,
            gate_first: true,
            air_at: 540.0,
            expand_shift: d.expand_shift + 120.0,
            tier_at: [240.0, NEVER],
            mix_over: &[
                (UnitKind::Umbra, 2, 0.0),
                (UnitKind::Monolith, 3, 0.0),
                (UnitKind::Bruiser, 8, 600.0),
            ],
            first: 420.0,
            first_by: 600.0,
            first_needs: Some(UnitKind::Umbra),
            wave: 7,
            look_first: true,
            foe_share: 0.33,
            all_in_after: NEVER,
            ..d
        },
        until_first: true,
        then: |d| d,
    },
    // Hard, the Expedition: Sellswords hired at once from its one Recruiting post, six out between 5:00 and 6:30 (its
    // workers before them), its Lab and its masts after them. After that wave it recovers into machines: its Factory at 4:00 before its Lab
    // (`Diff::air_first`), Drones, then a Buggy per two Sellswords; a wave that meets five fighters or more, more than it
    // has left, comes home and returns with eight and a Bruiser, or after its `all_in_after` without one (`Diff::recall_at`;
    // its top tier from 5:00 for it), every wave of its rallies home when visibly outmatched (`Diff::retreat_any`), and
    // two masts stand at home by 4:00. (Its Lab first until Dec 3: its melee line alone could not touch a motor pool's
    // Drones, and it won 33% of its Hard games; 45% with its Factory first in the forced-opening harness, 33% with its Lab
    // first and its Factory next. Four out between 3:30 and 5:00 until Dec 10, the Hard Kingdom pass: at the player's
    // income it won 12 of 64 forced games against Hard's Vanguard and Archer company, seeds 161-168, and 10 of 62 on
    // 169-176, both sizes and seatings; 26 of 64 and 29 of 61 so. Still held: against Medium's Kingdom it won 13 of 62,
    // `HELD`.)
    Opening {
        name: "Four sellswords",
        hq: EXPEDITION,
        levels: &[2],
        style: Style::Timing,
        tune: |d| Diff {
            // (its natural at saturation only once its press has gone, Dec 9: Hard's Expedition takes it before its first
            // wave at the player's income, and the Data center's 350 left this press at 6:00)
            spend: super::Spend {
                natural_after_first: true,
                ..d.spend
            },
            rax: 1,
            workers_first: true,
            towers: &[420.0, 480.0],
            tech_at: 300.0,
            first: 300.0,
            first_by: 390.0,
            wave: 10,
            ..d
        },
        until_first: true,
        then: |d| Diff {
            workers_first: true,
            recall_at: 5,
            recall_wave: 13,
            recall_needs: Some(UnitKind::Bruiser),
            retreat_any: true,
            tier_at: [300.0, NEVER],
            towers: &[150.0, 240.0, 480.0],
            air_first: true,
            air_at: 240.0,
            tech_at: 240.0,
            mix_over: &[(UnitKind::Scythe, 2, 0.0)],
            ..d
        },
    },
    // Hard, the Expedition: one Recruiting post, its Factory first at 2:00 and its Lab after it (`Diff::air_first`:
    // Drones first, then a Buggy beside each Sellsword, waited for once a Drone stands, `Diff::mix_waits`), masts at 2:30
    // and 4:00: sixteen out with a Buggy among them between 6:30 and 8:00 once worth what a look saw and a third of what it
    // holds (`Diff::look_first`, `foe_share`), its natural at saturation before its push since Dec 9 (its level's
    // `Spend`: after its window at Hard's old 18% bonus, it won 3 of 15 games against a bot's turtle at the player's
    // income, 15 of 15 with it); every wave of its rallies home when visibly outmatched. (Twelve between 5:00 and 6:30
    // until Dec 3: its army out when the Kingdom's first company came, and into the Castle watch's towers. Against the
    // Cavalry and siege's quicker Cannons it won 30% of its Hard games so, 39% now, in the 30-seed confirm. Its Drones
    // lost in a fight came back as Drones until Dec 4, the cheaper price first whenever its bank fell short: it won 33% of
    // its games against Hard's Kingdom so, 43% with its Buggies waited for, the forced-opening harness, 8 seeds; the
    // Cavalry and siege's two Castles beat it either way, 1 game in 32.)
    Opening {
        name: "Motor pool",
        hq: EXPEDITION,
        levels: &[2],
        style: Style::Timing,
        tune: |d| Diff {
            rax: 1,
            towers: &[150.0, 240.0],
            air_first: true,
            air_at: 150.0,
            tech_at: 150.0,
            mix_over: &[(UnitKind::Scythe, 1, 0.0)],
            first: 390.0,
            first_by: 480.0,
            first_needs: Some(UnitKind::Scythe),
            wave: 16,
            mix_waits: true,
            expand_shift: d.expand_shift + 60.0,
            look_first: true,
            foe_share: 0.33,
            all_in_after: NEVER,
            ..d
        },
        until_first: true,
        then: |d| Diff {
            retreat_any: true,
            ..d
        },
    },
    // Hard, the Expedition: one Recruiting post, a Sentry mast by its mine and another at 4:00, its Lab early and its
    // Portal next once five escorts stand (`Diff::gate_first`), its Uplink only after the Portal's first elite
    // (`Diff::relay_after_gate`), a Rover per two Sellswords and an Android per three (its top tier from 4:00, its
    // Factory and its natural later): eight with a Rover out between 6:00 and 9:00; every wave of its rallies home when
    // visibly outmatched. (It does not wait for its wave's worth, `Diff::look_first`, as the other tech openings do: so
    // it won 75% against Hard's Kingdom and the Kingdom 35% on 96, the lab, 30 seeds; 66% and 38% as it is.)
    Opening {
        name: "Portal",
        hq: EXPEDITION,
        levels: &[2],
        style: Style::Timing,
        tune: |d| Diff {
            rax: 1,
            towers: &[100.0, 240.0],
            // (a Sentry mast by its natural as it goes up, a third mast in all, Dec 10: its early natural stood bare
            // against the Kingdom's Vanguard and Archer company; it won 24 of 64 forced games against those two, seeds
            // 161-168, both sizes and seatings, 35 of 64 with it)
            tower_max: &[(BldgKind::Ward, 3)],
            spend: super::Spend {
                base_towers: 1,
                ..d.spend
            },
            tech_at: 150.0,
            gate_first: true,
            relay_after_gate: true,
            air_at: 540.0,
            expand_shift: d.expand_shift + 120.0,
            tier_at: [240.0, NEVER],
            // (its Bruisers from 10:00, Dec 9: one at 5:00 took its Rover's energy at the player's income)
            mix_over: &[
                (UnitKind::Monolith, 2, 0.0),
                (UnitKind::Umbra, 3, 0.0),
                (UnitKind::Bruiser, 8, 600.0),
            ],
            first: 360.0,
            first_by: 540.0,
            first_needs: Some(UnitKind::Monolith),
            wave: 8,
            ..d
        },
        until_first: true,
        then: |d| Diff {
            retreat_any: true,
            tower_max: &[(BldgKind::Ward, 3)],
            spend: super::Spend {
                base_towers: 1,
                ..d.spend
            },
            ..d
        },
    },
    // Hard, the Kingdom: two Barracks and a company of five Guards and five Archers out between 4:00 and 5:30, fives more
    // after it while it stands at the foe's buildings; every wave of its rallies home when visibly outmatched. Its natural
    // at 9:00 on 96, its level's 10:00 on bigger maps (its level's 7:00 on 96 until Dec 5: Hard's Kingdom won some 40% of
    // its games on 96 against Hard's Expedition, 64-73% on 128, this opening about 20% on 96, its Castle going up as the
    // Expedition's first big wave came; 49% with this opening's at 9:00, 55% with the Archer company's too, the lab, seeds
    // 101 to 160).
    Opening {
        name: "Vanguard",
        hq: KINGDOM,
        levels: &[2],
        style: Style::Timing,
        tune: |d| Diff {
            expand_at_of: &[(BldgKind::Core, 540.0, 600.0)],
            rax: 2,
            first: 240.0,
            first_by: 330.0,
            wave: 10,
            reinforce_group: 5,
            // (its Blacksmith after its company, Dec 9: at the player's income, half its price held from 2:30 left
            // its first wave five strong by 5:30 on some maps)
            tech_at: 330.0,
            ..d
        },
        until_first: true,
        then: |d| Diff {
            expand_at_of: &[(BldgKind::Core, 540.0, 600.0)],
            retreat_any: true,
            reinforce_group: 5,
            ..d
        },
    },
    // Hard, the Kingdom: two Barracks training Archers, a Guard per six of them: fourteen out between 6:00 and 7:00; its
    // line Archers all game, a Guard per three after its first wave, every wave of its rallying home when visibly
    // outmatched.
    Opening {
        name: "Archer company",
        hq: KINGDOM,
        levels: &[2],
        style: Style::Timing,
        tune: |d| Diff {
            rax: 2,
            line: Some(UnitKind::Lancer),
            mix_over: &[(UnitKind::Trooper, 6, 0.0)],
            first: 360.0,
            first_by: 390.0,
            wave: 14,
            ..d
        },
        until_first: true,
        then: |d| Diff {
            line: Some(UnitKind::Lancer),
            mix_over: &[(UnitKind::Trooper, 3, 0.0)],
            retreat_any: true,
            ..d
        },
    },
    // Hard, the Kingdom: its second Castle from 2:30, saved for before its other buildings (`Diff::natural_first`), two
    // Barracks, a Watchtower at 2:00 before its tech (`Diff::towers_first`) and another at 8:00, fourteen Villagers a
    // base and three more, its Blacksmith at 4:00, its Stables and Workshop after it, a Cannon and a Knight per four of
    // its line (its top tier from 7:00), its army before its buildings while it has less than the foe's it last saw
    // (`Diff::cover_mine`'s rule): fourteen out with a Cannon among them between 8:00 and 10:00, and every wave of its
    // rallying home when visibly outmatched. (Its Castle from 3:00, its Watchtowers after its other buildings and its
    // push by 12:00 until Dec 3: its Castle stood at 5:30, its first Cannon came at 10:30, its push went at 12:00 with 36,
    // and it won 36% of its Hard games; 54% now in the forced-opening harness, its Watchtower up before a Vanguard.) The
    // answer to a Portal: its Cannons outrange the masts and its Knights dive the Rovers (`AiScript::dive`).
    Opening {
        name: "Cavalry and siege",
        hq: KINGDOM,
        levels: &[2],
        style: Style::Timing,
        tune: |d| Diff {
            rax: 2,
            harv: 14,
            expand_at_of: &[(BldgKind::Core, 150.0, 150.0)],
            natural_first: true,
            tech_at: 240.0,
            tech_hold: 1.0,
            air_at: 360.0,
            tier_at: [420.0, NEVER],
            towers: &[120.0, 480.0],
            towers_first: true,
            mix_over: &[(UnitKind::SiegeTank, 4, 0.0), (UnitKind::Knight, 4, 0.0)],
            first: 480.0,
            first_by: 600.0,
            first_needs: Some(UnitKind::SiegeTank),
            wave: 14,
            cover_mine: true,
            ..d
        },
        until_first: true,
        then: |d| Diff {
            harv: 14,
            tier_at: [420.0, NEVER],
            mix_over: &[(UnitKind::SiegeTank, 4, 0.0), (UnitKind::Knight, 4, 0.0)],
            retreat_any: true,
            ..d
        },
    },
    // Hard, the Kingdom: a Watchtower by its mine at 2:00, another at 5:00 and 8:00, each before its other buildings but
    // its Barracks (`Diff::towers_first`), two Barracks and its Blacksmith from 2:00, then the Workshop and a Ballista per
    // four of its line (a Cannon per four from 8:00): fourteen out from 6:00, as the foe's natural goes up, once a look at
    // the foe's army finds it worth twice what it saw (`Diff::look_first`; a greedy foe's small army), else by 9:00
    // with what it has (its two Barracks spend as the gold comes: its Blacksmith waits until 8:30, its first Ballista
    // after 12:00); every wave of its rallies home when visibly outmatched. Its natural at 8:00 on 96, its level's 10:00 on bigger
    // maps. (At 7:00 on 96 until Dec 4, its level's: its factories stopped for the Castle as the Expedition's machines
    // came, its Blacksmith waited, and it won 26% of its games on 96 against Hard's Expedition against 62% on 128, the
    // forced-opening harness, 12 seeds; 46% on 96 at 8:00. Out between 7:00 and 9:00, waiting for its Ballista, until Dec
    // 6: it always went at 9:00 with some thirty, and a greedy one-base Expedition beat it in 14 games of 16; out by 7:00
    // whatever it saw, it beat that one in all 16 and lost to Hard's motor pool and Portal 2 games in 20, their masts and
    // escorts waiting; looking first, it beat that one in all 16 again and won 52% of its games against Hard's
    // Expedition, the bot league, 40 games, and the lab, seeds 101 to 160; at 1.6 times what it saw, 43%: a look that met
    // only the part of the foe's army at home sent it out as the foe's own wave came.)
    Opening {
        name: "Castle watch",
        hq: KINGDOM,
        levels: &[2],
        style: Style::Timing,
        tune: |d| Diff {
            rax: 2,
            towers: &[120.0, 300.0, 480.0],
            towers_first: true,
            expand_at_of: &[(BldgKind::Core, 480.0, 600.0)],
            tech_at: 120.0,
            air_at: 600.0,
            mix_over: &[(UnitKind::Bastion, 4, 0.0), (UnitKind::SiegeTank, 4, 480.0)],
            first: 360.0,
            first_by: 540.0,
            first_needs: None,
            wave_margin: 2.0,
            look_first: true,
            all_in_after: NEVER,
            wave: 14,
            ..d
        },
        until_first: true,
        then: |d| Diff {
            mix_over: &[(UnitKind::Bastion, 4, 0.0), (UnitKind::SiegeTank, 4, 0.0)],
            retreat_any: true,
            // (its natural still at 8:00 on 96 after its push: out by 7:00 since Dec 6, its level's 7:00 came back with it)
            expand_at_of: &[(BldgKind::Core, 480.0, 600.0)],
            ..d
        },
    },
    // Hard, the Kingdom, never drawn: the timing a Cavalry and siege switches to (`Wits::switch`, Dec 8) once its
    // Balloon has seen the foe's natural while the foe's army it saw stays small: three Barracks, a fourth at 5:00, no
    // tech and no tower before its first wave, Archers with a Guard per two of them: twelve out between 7:30 and 9:30,
    // on the natural before the foe's tech comes out (its first Android near 9:30), then its level's play.
    Opening {
        name: "Natural timing",
        hq: KINGDOM,
        levels: &[],
        style: Style::Timing,
        tune: |d| Diff {
            rax: 3,
            tech_at: NEVER,
            air_at: NEVER,
            towers: &[],
            line: Some(UnitKind::Lancer),
            mix_over: &[(UnitKind::Trooper, 2, 0.0)],
            first: 450.0,
            first_by: 570.0,
            wave: 12,
            ..d
        },
        until_first: true,
        then: |d| Diff {
            retreat_any: true,
            ..d
        },
    },
    // Hard, the Expedition, never drawn: the timing its motor pool switches to (`Wits::switch`, Dec 8) once it has seen
    // the foe's natural while the foe's army it saw stays small (a turtle with a few Archers and two towers): three
    // Factories training Buggies only, its Sellswords few, its own natural after its push: sixteen Buggies out between
    // 8:30 and 9:30 (8:00 and 9:00 until Dec 9, at Hard's 18% more gold), reinforced in threes every 20 seconds to the end,
    // before the foe's Cannons come. (A bot's turtle,
    // stelian-k1: about seven army supply at 8:00 and no Cannon before 11:00, beat Hard's Expedition 22 games in 40.)
    Opening {
        name: "Buggy timing",
        hq: EXPEDITION,
        levels: &[],
        style: Style::Timing,
        tune: |d| Diff {
            rax: 1,
            line_max: 2,
            towers: &[150.0],
            air_first: true,
            air_at: 150.0,
            tech_at: 150.0,
            air_factories: 3,
            air_only: Some(UnitKind::Scythe),
            first: 510.0,
            first_by: 570.0,
            wave: 26,
            expand_shift: d.expand_shift + 120.0,
            reinforce_every: 20.0,
            reinforce_group: 3,
            ..d
        },
        until_first: true,
        then: |d| Diff {
            air_factories: 3,
            air_only: Some(UnitKind::Scythe),
            reinforce_every: 20.0,
            reinforce_group: 3,
            ..d
        },
    },
];

/// Easy's floor: no opening of its sends its first wave before 8:00 (`Diff::first`).
pub const EASY_FIRST_FLOOR: f64 = 480.0;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::data::{DIFF, HUMANS, StyleDraws, VAEL, styled};

    #[test]
    fn each_people_has_two_openings_at_easy_and_a_draw_picks_each_as_often() {
        for f in [&HUMANS, &VAEL] {
            let rows = Opening::eligible(f.hq, 0);
            assert_eq!(rows.len(), 2, "{}", f.name);
            let mut n = [0; 2];
            for i in 0..1000 {
                let o = Opening::pick(&rows, i as f64 / 1000.0).unwrap();
                n[rows.iter().position(|r| r.name == o.name).unwrap()] += 1;
            }
            assert_eq!(n, [500, 500]);
        }
        assert!(
            Opening::eligible(HUMANS.hq, 3).is_empty(),
            "no rows: a style"
        );
    }

    #[test]
    fn each_medium_opening_has_a_window_from_5_00_to_10_00() {
        for f in [&HUMANS, &VAEL] {
            let rows = Opening::eligible(f.hq, 1);
            assert_eq!(rows.len(), 2, "{}", f.name);
            for o in rows {
                let d = styled(
                    (o.tune)(DIFF[1].for_people(f.hq)),
                    1,
                    o.style,
                    f.ai.mix,
                    &StyleDraws([0.5; 6]),
                );
                assert!(
                    d.first >= 300.0 && d.first_by <= 600.0 && d.first < d.first_by,
                    "{}",
                    o.name
                );
            }
        }
    }

    #[test]
    fn hard_s_expedition_presses_from_3_30_to_6_30_or_techs_from_6_00_to_10_00() {
        let rows = Opening::eligible(VAEL.hq, 2);
        assert_eq!(rows.len(), 3);
        for o in rows {
            let d = styled(
                (o.tune)(DIFF[2].for_people(VAEL.hq)),
                2,
                o.style,
                VAEL.ai.mix,
                &StyleDraws([0.5; 6]),
            );
            // (the Portal's push and the motor pool's are their tech's, its gate or its Factory first; the Sellswords press)
            let (lo, hi) = if d.gate_first || d.air_first {
                (360.0, 600.0)
            } else {
                (210.0, 390.0)
            };
            assert!(
                d.first >= lo && d.first_by <= hi && d.first < d.first_by,
                "{}: {}-{}",
                o.name,
                d.first,
                d.first_by
            );
            assert_eq!(d.rax, 1, "{}: one Recruiting post to start", o.name);
            assert_eq!(d.income, DIFF[2].income, "{}: skill, not a bonus", o.name);
        }
        assert!(Opening::eligible(VAEL.hq, 3).is_empty(), "Brutal: its own");
    }

    #[test]
    fn hard_s_kingdom_presses_from_3_30_to_6_30_or_techs_from_6_00_to_10_00_or_masses_from_8_00_to_14_00()
     {
        // (the spec's Hard windows: pressure 3:30-6:30, defense and tech 6:00-10:00, cavalry and siege 9:00-14:00; the
        // two-Castle push from 8:00, its Cannons its push's unit)
        let rows = Opening::eligible(HUMANS.hq, 2);
        assert_eq!(rows.len(), 4);
        for o in rows {
            let d = styled(
                (o.tune)(DIFF[2].for_people(HUMANS.hq)),
                2,
                o.style,
                HUMANS.ai.mix,
                &StyleDraws([0.5; 6]),
            );
            // (its watch's push is its defense's; its two Castles' its siege's; the others press)
            let (lo, hi) = match d.first_needs {
                _ if d.towers_first => (360.0, 600.0),
                Some(UnitKind::SiegeTank) | Some(UnitKind::Knight) => (480.0, 840.0),
                _ => (210.0, 390.0),
            };
            assert!(
                d.first >= lo && d.first_by <= hi && d.first < d.first_by,
                "{}: {}-{}",
                o.name,
                d.first,
                d.first_by
            );
            assert_eq!(d.income, DIFF[2].income, "{}: skill, not a bonus", o.name);
        }
        assert!(
            Opening::eligible(HUMANS.hq, 3).is_empty(),
            "Brutal: its own"
        );
    }

    #[test]
    fn a_forced_opening_is_its_level_s_row_of_that_name() {
        for level in [1, 2] {
            let o = Opening::eligible(VAEL.hq, level)
                .into_iter()
                .find(|o| o.name == "Portal")
                .unwrap();
            assert!(o.levels.contains(&level));
            assert!(std::ptr::eq(&OPENINGS[o.index()], o), "its own index");
        }
    }

    #[test]
    fn no_easy_opening_leaves_before_8_00() {
        for o in OPENINGS.iter().filter(|o| o.levels.contains(&0)) {
            let f = if o.hq == HUMANS.hq { &HUMANS } else { &VAEL };
            let mix = f.ai.mix;
            let d = styled(
                (o.tune)(DIFF[0].for_people(f.hq)),
                0,
                o.style,
                mix,
                &StyleDraws([0.5; 6]),
            );
            assert!(d.first >= EASY_FIRST_FLOOR, "{}: {}", o.name, d.first);
            assert!(d.first_by >= d.first && d.first_by == NEVER, "{}", o.name);
        }
    }
}
