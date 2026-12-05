import { button, folder, LevaInputs, useControls } from 'leva'
import { useEffect } from 'react'
import { atomText } from './atomText.ts'
import { optionKeys, viewOptions, type Folder, type ViewOptions } from './options.ts'
import { cells } from './pdb/cell.ts'
import { assemblyChoices } from './pdb/placements.ts'
import type { Structure } from './pdb/structure.ts'
import { presetList, presets, withPreset } from './presets.ts'
import { optionShows } from './shownOptions.ts'
import { statusText } from './statusText.ts'
import { entryHolds, examples, firstEntry, shownAtoms, tooLargeStyle, useStore } from './store.ts'
import { styles } from './viewer/styles.ts'

// Each example as the panel lists it, such as "1BNA B-DNA"
const exampleOptions = Object.fromEntries(examples.map((example) => [`${example.id} ${example.name}`, example.id]))

// The styles by their labels in the panel
const styleOptions = Object.fromEntries(styles.map((style) => [style.label, style.id]))

// The Assembly list's choices for an entry, each assembly by its label and ID, after the asymmetric unit, which every
// entry has, the same object for each entry's assemblies
const assemblyLists = new WeakMap<Structure['assemblies'], Record<string, string>>()
function assemblyOptions(structure: Structure) {
  let list = assemblyLists.get(structure.assemblies)
  if (!list) {
    list = { 'asymmetric unit': viewOptions.assembly.default }
    for (const choice of assemblyChoices(structure)) list[choice.label] = choice.id
    assemblyLists.set(structure.assemblies, list)
  }
  return list
}

// The options as the controls built from the table show them: all but those whose choices follow the entry, which
// have controls of their own
function tableValues(options: ViewOptions): PanelValues {
  const values: PanelValues = { ...options }
  for (const key of optionKeys) if (viewOptions[key].kind === 'entry') delete values[key]
  return values
}

// What the controls below the Preset list can be set to: the options, by their keys, which leva's own types can't see
// inside folders built from the table, and the panel's own fields
interface PanelValues extends Partial<ViewOptions> {
  example?: string
  id?: string
  webgl?: boolean
  renderer?: string
  entry?: string
  shown?: string
  picked?: string
  status?: string
}
type PanelControls = [values: unknown, set: (values: PanelValues) => void, get: unknown]

interface PanelProps {
  forceWebGL: boolean
  setForceWebGL: (forceWebGL: boolean) => void
  // Which backend is drawing
  renderer: string
}

// The leva panel: the view options go to the store as they change, and the entry's details come back read-only. The
// controls follow the store's options, which a preset sets all at once. The Preset, Example and Use WebGL 2 handlers
// act only on changes made in the panel, so the values set below don't echo back
export function Panel({ forceWebGL, setForceWebGL, renderer }: PanelProps) {
  const options = useStore((s) => s.options)
  // The same object while the entry's atoms and models stand
  const held = useStore(entryHolds)
  // The names the Preset list offers for the options and the entry
  const presetNames = presetList(options, held).names

  // The Preset list, in controls of its own, ahead of the rest, so that it sits at the top of the panel, as it sets
  // most of what's below it: choosing a preset sets every option of its look at once. They're built again as the names
  // the list offers change, which gives the list its new names and leaves what it reads to the effect below. Built
  // again, leva hands the list's handler the choice it already holds, as it does at first, which sets nothing: only a
  // choice made in the panel since does
  const [, setPreset] = useControls(
    () => ({
      preset: {
        label: 'Preset',
        options: presetNames,
        value: presetList(options, held).reads,
        onChange: (name: string, _path, { initial, fromPanel }) => {
          if (initial || !fromPanel) return
          const chosen = presets.find((candidate) => candidate.name === name)
          const { options: current, setOptions } = useStore.getState()
          if (chosen) setOptions(withPreset(current, chosen))
        },
      },
    }),
    [presetNames],
  )
  const id = useStore((s) => s.id)
  const title = useStore((s) => s.title)
  // The latest load's state, how far it has come and whether the entry's burial has landed, or the style it's too large
  // for, as one line of text
  const status = useStore((s) =>
    statusText({ status: s.status, error: s.error, progress: s.progress, burial: s.burial, tooLarge: tooLargeStyle(s) }),
  )
  const shown = useStore((s) => shownAtoms(s).count)
  // The picked atom named, by the copy it's in where an assembly places it, which stands as an entry's later batches
  // arrive
  const picked = useStore((s) =>
    s.picked === null
      ? ''
      : atomText(s.structure, s.picked, s.models.length > 1, s.pickedPiece > 0 ? (s.placements.pieces.names[s.pickedPiece] ?? null) : null),
  )

  const [, set]: PanelControls = useControls(() => {
    const { load, setOptions } = useStore.getState()

    // The control of one option, which sets the option as it changes, shown only while the options and the entry leave
    // it something to change. The test reads the store, not the panel's own values: leva runs it whenever a value of
    // the panel's is set, which the effects below do with every change of the options and of the entry
    const control = <K extends keyof ViewOptions>(option: K) => {
      const entry = viewOptions[option]
      const hides = entry.shownFor !== 'every' || entry.shownWhile !== undefined
      const shows = () => {
        const state = useStore.getState()
        return optionShows(option, state.options, entryHolds(state))
      }
      const render = hides ? shows : undefined
      const onChange = (value: ViewOptions[K]) => {
        const changes: Partial<ViewOptions> = {}
        changes[option] = value
        setOptions(changes)
      }
      const common = { label: entry.label, onChange, ...(render && { render }) }
      if (entry.kind === 'slider') return { ...common, value: entry.default, min: entry.min, max: entry.max, step: entry.step }
      if (entry.kind === 'switch') return { ...common, value: entry.default }
      if (entry.kind === 'choice') return { ...common, options: entry.choices, value: entry.default }
      return { ...common, options: styleOptions, value: entry.default }
    }
    // A folder's controls, in the table's order, but for those whose choices follow the entry, which are built below
    const controls = (name: Folder) =>
      Object.fromEntries(
        optionKeys
          .filter((option) => viewOptions[option].folder === name && viewOptions[option].kind !== 'entry')
          .map((option) => [option, control(option)]),
      )

    return {
      example: {
        label: 'Example',
        options: exampleOptions,
        value: firstEntry,
        onChange: (example: string, _path, { fromPanel }) => {
          if (fromPanel) void load(example, true)
        },
      },
      // Without the type, leva takes an ID like 1CRN for the number 1 with the unit CRN, as in 10px
      id: { label: 'PDB ID', value: firstEntry, type: LevaInputs.STRING },
      Load: button((get) => void load(String(get('id')))),
      // Atoms and Scene start folded: they hold the controls that change what's drawn and the scene around it, which a
      // visitor reaches for after the look and the colour, so that the entry, the look, the colour and the read-outs,
      // the Status among them, sit together near the top of a panel that would otherwise run past a short window
      Look: folder(controls('Look')),
      Colour: folder(controls('Colour')),
      Atoms: folder(controls('Atoms'), { collapsed: true }),
      Scene: folder(controls('Scene'), { collapsed: true }),
      Info: folder({
        webgl: {
          label: 'Use WebGL 2',
          value: forceWebGL,
          // Inside a folder, leva's types leave a transient control out of set, which the effect below calls with it
          transient: false,
          onChange: (webgl: boolean, _path, { fromPanel }) => {
            if (fromPanel) setForceWebGL(webgl)
          },
        },
        renderer: { label: 'Renderer', value: '', editable: false },
        entry: { label: 'Entry', value: '', editable: false },
        shown: { label: 'Atoms shown', value: '', editable: false },
        picked: { label: 'Picked', value: '', editable: false },
        status: { label: 'Status', value: '', editable: false },
      }),
    }
  })

  // The Assembly list, in controls of its own, as its choices are the entry's: built again as they change, the way the
  // Preset list is, which gives it the entry's choices and leaves what it reads to the effect below. It sits at the
  // top of the Atoms folder, which it joins, and shows only while the entry has an assembly to offer
  const assemblies = useStore((s) => assemblyOptions(s.structure))
  const [, setAssembly] = useControls(
    'Atoms',
    () => ({
      assembly: {
        label: viewOptions.assembly.label,
        options: assemblies,
        value: useStore.getState().options.assembly,
        order: -1,
        render: () => {
          const state = useStore.getState()
          return optionShows('assembly', state.options, entryHolds(state))
        },
        onChange: (choice: string, _path: string, { initial, fromPanel }: { initial: boolean; fromPanel: boolean }) => {
          if (initial || !fromPanel) return
          useStore.getState().setOptions({ assembly: choice })
        },
      },
    }),
    { collapsed: true },
    [assemblies],
  )

  // The controls show the options, so that a preset moves every control it sets, and the Preset list names the preset
  // they're of for the entry, or reads custom, which it lists by now. Each control the options move tells the store
  // its value, which it already has. Setting them also has leva test again which controls show, against the options
  // and the entry as they now are
  useEffect(() => {
    setPreset({ preset: presetList(options, held).reads })
    setAssembly({ assembly: options.assembly })
    set(tableValues(options))
  }, [setPreset, setAssembly, set, options, held])

  // Once an entry has loaded, the ID field shows it, and so does the example list if it's one of the examples. A cell,
  // which no ID typed loads, is shown by the list alone
  useEffect(() => {
    if (!id) return
    const example = examples.some((listed) => listed.id === id)
    set(cells.has(id) ? { example: id } : example ? { id, example: id } : { id })
  }, [set, id])

  // The checkbox follows the flag, which a WebGPU failure also sets
  useEffect(() => {
    set({ webgl: forceWebGL, renderer: renderer || 'Starting…' })
  }, [set, forceWebGL, renderer])

  useEffect(() => {
    set({
      entry: id ? `${id}: ${title}` : '',
      shown: id ? shown.toLocaleString('en') : '',
      status,
    })
  }, [set, id, title, shown, status])

  useEffect(() => {
    set({ picked })
  }, [set, picked])

  return null
}
