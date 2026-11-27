<script>
  // The country block every rule tab shares. The project's countries are the scope ("any of"); the rule's rows
  // narrow it. Rows hold ISO codes, as read by countryRows() in backend/ontology.js.
  export let rows = { all: [], any: [], any2: [], none: [] }
  export let countries = []
  export let projectCountries = []
  export let onChange = () => {}

  const ROWS = [
    ['all', 'All of', 'Every one of these countries must be involved'],
    ['any', 'Any of', 'At least one of these countries must be involved'],
    // Only rules saved with two "any" lists have this row; it still applies and can only be emptied.
    ['any2', 'And any of', 'A second "any of" list kept from an older rule. Remove its countries to drop it.'],
    ['none', 'None of', 'Skip anything that involves one of these countries'],
  ]
  $: nameOf = Object.fromEntries(countries.map(c => [String(c.code).toUpperCase(), c.name]))
  $: used = new Set(ROWS.flatMap(([key]) => rows[key] || []))
  $: options = countries.filter(c => c.code && !used.has(String(c.code).toUpperCase())).sort((a, b) => a.name.localeCompare(b.name))
  $: scope = projectCountries.map(code => nameOf[String(code).toUpperCase()] || code)

  function add(key, event) {
    const code = event.target.value
    event.target.value = ''
    if (code) onChange({ ...rows, [key]: [...rows[key], code] })
  }
  const remove = (key, code) => onChange({ ...rows, [key]: rows[key].filter(c => c !== code) })
</script>

<div class="country-rows">
  <p class="scope">
    {#if scope.length}
      Project scope: any of <strong>{scope.join(', ')}</strong>.
    {:else}
      No project countries selected yet.
    {/if}
    The rows below narrow it for this rule. A project country can go in a row too.
  </p>
  {#each ROWS as [key, label, tip]}
    {#if key !== 'any2' || rows.any2?.length}
      <div class="row">
        <span class="row-label" title={tip}>{label}</span>
        {#each rows[key] || [] as code}
          <span class="chip" class:chip--none={key === 'none'}>
            {nameOf[code] || code}
            <button class="chip-remove" aria-label="Remove {nameOf[code] || code} from {label}" on:click={() => remove(key, code)}>×</button>
          </span>
        {/each}
        {#if key !== 'any2'}
          <select class="add" aria-label="Add a country to {label}" title={tip} on:change={event => add(key, event)}>
            <option value="">+ Add country…</option>
            {#each options as c}
              <option value={String(c.code).toUpperCase()}>{c.name}</option>
            {/each}
          </select>
        {/if}
      </div>
    {/if}
  {/each}
</div>

<style>
  .scope { color: var(--text-muted); font-size: 0.78rem; line-height: 1.4; margin: 0 0 0.5rem; }
  .row { align-items: center; display: flex; flex-wrap: wrap; gap: 0.35rem; margin-top: 0.4rem; }
  .row-label { color: var(--text-muted); font-size: 0.75rem; font-weight: 600; width: 5.5rem; }
  .chip {
    align-items: center;
    background: var(--accent-soft);
    border: 1px solid var(--accent-light);
    border-radius: 14px;
    color: var(--accent-strong);
    display: inline-flex;
    font-size: 0.78rem;
    font-weight: 500;
    gap: 0.3rem;
    padding: 0.2rem 0.4rem 0.2rem 0.7rem;
  }
  .chip--none { background: #fee2e2; border-color: #fca5a5; color: #991b1b; text-decoration: line-through; }
  .chip-remove { background: none; border: none; color: inherit; cursor: pointer; font-size: 1rem; line-height: 1; padding: 0; }
  .add {
    background: var(--bg-card);
    border: 1px dashed var(--border);
    border-radius: 14px;
    color: var(--text-muted);
    cursor: pointer;
    font-size: 0.75rem;
    padding: 0.2rem 0.55rem;
  }
  .add:focus { border-color: var(--accent); outline: none; }
</style>
