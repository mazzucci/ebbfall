// The lab's mock of the commander's model: the shared mock (site/commander/mock.js, which the relay answers from while
// no model key is set), with a typed order's building looked up in the game's data tables (its keys and names), as the
// adapter's vocabulary has them.
import data from '../../src/engine/pkg/data.js';
import { vocabulary } from '../../src/client/commander/adapter.js';
import { mockTurn, mockOrder as order } from '../../site/commander/mock.js';

export { mockTurn };

/** A typed order as patch lines, or a `say` that it was not understood. */
export function mockOrder(text, view) {
  const vocab = vocabulary(data, view.people);
  const bldgName = (word) => {
    const i = vocab.bldg.get(word.replace(/[^a-z]/g, ''));
    if (i === undefined) return null;
    const key = data.schema.bldgKinds[i];
    return (data.units[key] ?? data.buildings[key])?.name ?? key;
  };
  return order(text, view, { bldgName });
}
