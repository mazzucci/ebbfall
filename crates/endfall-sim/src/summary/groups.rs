//! The commander's groups: a seat's army clustered by distance (single link within `LINK` tiles), each cluster with a
//! label (`g1`, `g2`, ...) kept for as long as its group lives, new groups numbered on. Read-only, outside the hash.

use crate::data::TILE;
use crate::map::Id;
use crate::world::World;

/// Units this near (tiles) to one of a cluster are in it.
pub const LINK: f64 = 8.0;

/// `ids` (living units) in clusters: each in id order, the clusters in order of their lowest id.
pub(super) fn clusters(w: &World, ids: &[Id]) -> Vec<Vec<Id>> {
    let pos: Vec<(f64, f64)> = ids
        .iter()
        .map(|&id| w.unit(id).map_or((0.0, 0.0), |u| (u.x, u.y)))
        .collect();
    let mut root: Vec<usize> = (0..ids.len()).collect();
    fn find(root: &mut [usize], mut i: usize) -> usize {
        while root[i] != i {
            root[i] = root[root[i]];
            i = root[i];
        }
        i
    }
    let reach = LINK * TILE;
    for i in 0..ids.len() {
        for j in i + 1..ids.len() {
            let (dx, dy) = (pos[i].0 - pos[j].0, pos[i].1 - pos[j].1);
            if dx * dx + dy * dy <= reach * reach {
                let (a, b) = (find(&mut root, i), find(&mut root, j));
                root[a.max(b)] = a.min(b);
            }
        }
    }
    let mut out: Vec<(usize, Vec<Id>)> = Vec::new();
    for (i, &id) in ids.iter().enumerate() {
        let r = find(&mut root, i);
        match out.iter_mut().find(|c| c.0 == r) {
            Some(c) => c.1.push(id),
            None => out.push((r, vec![id])),
        }
    }
    out.into_iter()
        .map(|(_, mut c)| {
            c.sort_unstable();
            c
        })
        .collect()
}

/// The labels given: (number, its units).
#[derive(Clone, Debug)]
pub(super) struct Labels {
    named: Vec<(u32, Vec<Id>)>,
    next: u32,
}

impl Default for Labels {
    fn default() -> Labels {
        Labels {
            named: Vec::new(),
            next: 1,
        }
    }
}

fn label(n: u32) -> String {
    format!("g{n}")
}

impl Labels {
    /// Labels whose units are all gone are dropped.
    pub fn prune(&mut self, w: &World) {
        self.named
            .retain(|(_, ids)| ids.iter().any(|&id| w.unit(id).is_some()));
    }

    /// A label for each cluster (the header's): the label sharing most of its units (each label once; ties: the older),
    /// else a new one. A label no cluster took is dropped: its units are in other groups now.
    pub fn assign(&mut self, clusters: &[Vec<Id>]) -> Vec<String> {
        let mut used: Vec<u32> = Vec::new();
        let mut named: Vec<(u32, Vec<Id>)> = Vec::new();
        let mut out = Vec::new();
        for c in clusters {
            let best = self
                .named
                .iter()
                .filter(|(n, _)| !used.contains(n))
                .map(|(n, ids)| (ids.iter().filter(|id| c.contains(id)).count(), *n))
                .filter(|&(shared, _)| shared > 0)
                .max_by(|a, b| a.0.cmp(&b.0).then(b.1.cmp(&a.1)));
            let n = match best {
                Some((_, n)) => n,
                None => {
                    self.next += 1;
                    self.next - 1
                }
            };
            used.push(n);
            named.push((n, c.clone()));
            out.push(label(n));
        }
        named.sort_by_key(|g| g.0);
        self.named = named;
        out
    }

    /// The label of cluster `ids` (an idle line's): the label sharing most of its units (ties: the older), its units
    /// now these (a unit joining a group folds into its label), else a new one.
    pub fn of(&mut self, ids: &[Id]) -> String {
        let best = self
            .named
            .iter()
            .enumerate()
            .map(|(i, (n, g))| (ids.iter().filter(|id| g.contains(id)).count(), *n, i))
            .filter(|b| b.0 > 0)
            .max_by(|a, b| a.0.cmp(&b.0).then(b.1.cmp(&a.1)));
        if let Some((_, n, i)) = best {
            self.named[i].1 = ids.to_vec();
            return label(n);
        }
        let n = self.next;
        self.next += 1;
        self.named.push((n, ids.to_vec()));
        label(n)
    }
}
