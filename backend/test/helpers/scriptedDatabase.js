const { stubDatabase } = require('./routeHarness');

const WRITES = ['insert', 'update', 'upsert', 'delete'];

// Records every query as { table, op, values, columns, options, filters: [[name, ...args]] } and lets
// `respond` answer it with { data, error, count }. Profiles match the role tokens of routeHarness.
function createScriptedDatabase(respond) {
  const calls = [];
  const client = stubDatabase(({ table, calls: chain }) => {
    if (table === 'profiles') return undefined;
    const write = chain.find(([name]) => WRITES.includes(name));
    const select = chain.find(([name]) => name === 'select');
    const call = {
      table,
      op: write?.[0] || 'select',
      values: write?.[1],
      columns: select?.[1],
      options: select?.[2],
      filters: chain.filter(([name]) => name !== 'select' && !WRITES.includes(name)),
    };
    calls.push(call);
    return { ...respond(call) };
  });
  return { client, calls };
}

const filterValue = (call, name, column) => call.filters.find((filter) => filter[0] === name && filter[1] === column)?.[2];

module.exports = { createScriptedDatabase, filterValue };
