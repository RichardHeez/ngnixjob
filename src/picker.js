import { h } from './lib.js';
import { field, input } from './views.js';

/** A text box that suggests people. The number after # says exactly who is meant. */
export function personPicker(db, { need, text }) {
  const label = (p) => `${p.name} #${p.id}`;
  return {
    async names() {
      const all = await db.all('SELECT id,name FROM people ORDER BY lower(name)');
      return { all, list: h`<datalist id="people">${all.map((p) => h`<option value="${label(p)}">`)}</datalist>` };
    },
    personField: (value = '', title = 'Person', hint = '') => field(title, input('person', value, 'list="people" autocomplete="off" placeholder="Start typing a name"'), hint),
    async personOf(req) {
      const v = text(req.body.person);
      if (!v) return null;
      const id = v.match(/#(\d{1,9})$/)?.[1];
      return need(id && await db.get('SELECT id,name FROM people WHERE id=?', +id), 'Choose the person from the list that appears while you type.');
    },
  };
}
