import { InstanceBase, InstanceStatus, Regex, combineRgb, runEntrypoint } from '@companion-module/base'

const POLL_MS = 400

function hexToRgb(hex) {
	const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || ''))
	if (!m) return combineRgb(0, 120, 255)
	const n = parseInt(m[1], 16)
	return combineRgb((n >> 16) & 255, (n >> 8) & 255, n & 255)
}
function numToHex(n) {
	if (typeof n === 'string') return n.startsWith('#') ? n : '#' + n
	return '#' + Number(n || 0).toString(16).padStart(6, '0')
}

class DmxStyringInstance extends InstanceBase {
	async init(config) {
		this.config = config
		this.state = { master: 255, blackout: false, activeSceneNumber: null, scenes: [], fixtures: [] }
		this.structureKey = ''
		this.updateDefinitions()
		this.startPolling()
	}

	async destroy() {
		clearInterval(this.timer)
	}

	async configUpdated(config) {
		this.config = config
		this.startPolling()
	}

	getConfigFields() {
		return [
			{ type: 'static-text', id: 'info', width: 12, label: 'Info', value: 'IP og port på den PC, der kører DMX-styring. Brug 127.0.0.1, hvis det er denne PC.' },
			{ type: 'textinput', id: 'host', label: 'IP-adresse', width: 8, default: '127.0.0.1', regex: Regex.HOSTNAME },
			{ type: 'number', id: 'port', label: 'Port', width: 4, default: 8080, min: 1, max: 65535 },
		]
	}

	baseUrl() {
		return `http://${this.config.host || '127.0.0.1'}:${this.config.port || 8080}/api`
	}

	// ---------- Kommunikation ----------
	startPolling() {
		clearInterval(this.timer)
		this.updateStatus(InstanceStatus.Connecting)
		this.poll()
		this.timer = setInterval(() => this.poll(), POLL_MS)
	}

	async poll() {
		try {
			const res = await fetch(`${this.baseUrl()}/state`, { signal: AbortSignal.timeout(2000) })
			if (!res.ok) throw new Error(`HTTP ${res.status}`)
			this.applyState(await res.json())
			if (this.lastError !== null) {
				this.updateStatus(InstanceStatus.Ok)
				this.lastError = null
			}
		} catch (err) {
			const msg = err?.name === 'TimeoutError' ? 'Ingen svar' : String(err?.message || err)
			if (this.lastError !== msg) {
				this.lastError = msg
				this.updateStatus(InstanceStatus.ConnectionFailure, msg)
				this.log('warn', `Kan ikke nå DMX-styring: ${msg}`)
			}
		}
	}

	async cmd(path, value) {
		const q = value === undefined || value === null || value === '' ? '' : `?value=${encodeURIComponent(value)}`
		try {
			const res = await fetch(`${this.baseUrl()}/cmd/${path}${q}`, { signal: AbortSignal.timeout(3000) })
			const data = await res.json().catch(() => ({}))
			if (!res.ok) this.log('warn', `${path}: ${data.error || res.status}`)
			this.poll()
		} catch (err) {
			this.log('error', `${path}: ${err.message}`)
		}
	}

	applyState(st) {
		this.state = st
		st.effects = st.effects || []
		const key = JSON.stringify([st.scenes.map((s) => [s.number, s.name, s.color]), st.fixtures.map((f) => [f.id, f.name]), st.effects.map((e) => [e.number, e.name, e.color])])
		if (key !== this.structureKey) {
			this.structureKey = key
			this.updateDefinitions()
		}
		const active = st.scenes.find((s) => s.active)
		const vars = {
			master: Math.round((st.master / 255) * 100),
			blackout: st.blackout ? 'Til' : 'Fra',
			active_scene: active ? active.number : 0,
			active_scene_name: active ? active.name : '',
		}
		for (const s of st.scenes) vars[`scene_${s.number}_name`] = s.name
		for (const e of st.effects) vars[`effect_${e.number}_name`] = e.name
		vars.effects_running = st.effects.filter((e) => e.running).map((e) => e.name).join(', ')
		for (const f of st.fixtures) vars[`fixture_${f.id}_intensity`] = f.intensity
		this.setVariableValues(vars)
		this.checkFeedbacks('scene_active', 'blackout_on', 'fixture_on', 'master_level', 'effect_running')
	}

	// ---------- Definitioner ----------
	effectChoices() {
		const c = (this.state.effects || []).map((e) => ({ id: e.number, label: `${e.number}. ${e.name}` }))
		return c.length ? c : [{ id: 1, label: '1. (ingen effekter endnu)' }]
	}
	sceneChoices() {
		const c = this.state.scenes.map((s) => ({ id: s.number, label: `${s.number}. ${s.name}` }))
		return c.length ? c : [{ id: 1, label: '1. (ingen scener endnu)' }]
	}
	fixtureChoices(withAll = true) {
		const c = this.state.fixtures.map((f) => ({ id: String(f.id), label: `${f.id}. ${f.name}` }))
		return withAll ? [{ id: 'all', label: 'Alle lamper' }, ...c] : c
	}

	updateDefinitions() {
		const scenes = this.sceneChoices()
		const fixtures = this.fixtureChoices()
		const fadeOpt = { type: 'textinput', id: 'fade', label: 'Fade-tid i sekunder (tom = scenens egen)', default: '', useVariables: true }
		const fxPath = (id) => (id === 'all' ? 'all' : `fixture/${id}`)

		this.setActionDefinitions({
			scene_go: {
				name: 'Start scene',
				options: [{ type: 'dropdown', id: 'scene', label: 'Scene', default: scenes[0].id, choices: scenes, allowCustom: true }, fadeOpt],
				callback: async (a, ctx) => this.cmd(`scene/${a.options.scene}/go`, await ctx.parseVariablesInString(a.options.fade)),
			},
			scene_toggle: {
				name: 'Tænd/sluk scene (toggle)',
				options: [{ type: 'dropdown', id: 'scene', label: 'Scene', default: scenes[0].id, choices: scenes, allowCustom: true }, fadeOpt],
				callback: async (a, ctx) => this.cmd(`scene/${a.options.scene}/toggle`, await ctx.parseVariablesInString(a.options.fade)),
			},
			all_off: {
				name: 'Sluk alt (fade)',
				options: [{ ...fadeOpt, label: 'Fade-tid i sekunder (tom = standard)' }],
				callback: async (a, ctx) => this.cmd('off', await ctx.parseVariablesInString(a.options.fade)),
			},
			master_set: {
				name: 'Master: sæt niveau',
				options: [{ type: 'number', id: 'value', label: 'Niveau (%)', default: 100, min: 0, max: 100, range: true }],
				callback: (a) => this.cmd('master', a.options.value),
			},
			master_adjust: {
				name: 'Master: op/ned',
				options: [{ type: 'number', id: 'value', label: 'Ændring i % (negativ = ned)', default: 10, min: -100, max: 100 }],
				callback: (a) => this.cmd(a.options.value >= 0 ? 'master/up' : 'master/down', Math.abs(a.options.value)),
			},
			blackout: {
				name: 'Blackout',
				options: [{ type: 'dropdown', id: 'mode', label: 'Handling', default: 'toggle', choices: [{ id: 'toggle', label: 'Skift' }, { id: '1', label: 'Til' }, { id: '0', label: 'Fra' }] }],
				callback: (a) => this.cmd('blackout', a.options.mode === 'toggle' ? '' : a.options.mode),
			},
			fixture_intensity: {
				name: 'Lampe: lysstyrke',
				options: [
					{ type: 'dropdown', id: 'fixture', label: 'Lampe', default: 'all', choices: fixtures },
					{ type: 'number', id: 'value', label: 'Lysstyrke (%)', default: 100, min: 0, max: 100, range: true },
				],
				callback: (a) => this.cmd(`${fxPath(a.options.fixture)}/intensity`, a.options.value),
			},
			fixture_color: {
				name: 'Lampe: farve',
				options: [
					{ type: 'dropdown', id: 'fixture', label: 'Lampe', default: 'all', choices: fixtures },
					{ type: 'colorpicker', id: 'color', label: 'Farve', default: combineRgb(255, 0, 0) },
				],
				callback: (a) => this.cmd(`${fxPath(a.options.fixture)}/color`, numToHex(a.options.color)),
			},
			effect_control: {
				name: 'Effekt: start/stop',
				options: [
					{ type: 'dropdown', id: 'effect', label: 'Effekt', default: this.effectChoices()[0].id, choices: this.effectChoices(), allowCustom: true },
					{ type: 'dropdown', id: 'mode', label: 'Handling', default: 'toggle', choices: [{ id: 'toggle', label: 'Skift (til/fra)' }, { id: 'start', label: 'Start' }, { id: 'stop', label: 'Stop' }] },
				],
				callback: (a) => this.cmd(`effect/${a.options.effect}/${a.options.mode}`),
			},
			effect_stop_all: {
				name: 'Effekt: stop alle',
				options: [],
				callback: () => this.cmd('effect/stop'),
			},
			fixture_channel: {
				name: 'Lampe: rå kanalværdi',
				options: [
					{ type: 'dropdown', id: 'fixture', label: 'Lampe', default: fixtures[1]?.id ?? 'all', choices: fixtures },
					{ type: 'number', id: 'channel', label: 'Kanal i lampen (1 = første)', default: 1, min: 1, max: 512 },
					{ type: 'number', id: 'value', label: 'Værdi (0–255)', default: 255, min: 0, max: 255 },
				],
				callback: (a) => this.cmd(`${fxPath(a.options.fixture)}/channel/${a.options.channel}`, a.options.value),
			},
		})

		this.setFeedbackDefinitions({
			scene_active: {
				name: 'Scene er aktiv',
				type: 'boolean',
				defaultStyle: { bgcolor: combineRgb(0, 160, 60), color: combineRgb(255, 255, 255) },
				options: [{ type: 'dropdown', id: 'scene', label: 'Scene', default: scenes[0].id, choices: scenes, allowCustom: true }],
				callback: (fb) => !!this.state.scenes.find((s) => String(s.number) === String(fb.options.scene))?.active,
			},
			blackout_on: {
				name: 'Blackout er slået til',
				type: 'boolean',
				defaultStyle: { bgcolor: combineRgb(220, 0, 0), color: combineRgb(255, 255, 255) },
				options: [],
				callback: () => !!this.state.blackout,
			},
			fixture_on: {
				name: 'Lampe lyser',
				type: 'boolean',
				defaultStyle: { bgcolor: combineRgb(245, 185, 66), color: combineRgb(0, 0, 0) },
				options: [{ type: 'dropdown', id: 'fixture', label: 'Lampe', default: this.fixtureChoices(false)[0]?.id ?? '1', choices: this.fixtureChoices(false) }],
				callback: (fb) => (this.state.fixtures.find((f) => String(f.id) === String(fb.options.fixture))?.intensity ?? 0) > 0,
			},
			effect_running: {
				name: 'Effekt kører',
				type: 'boolean',
				defaultStyle: { bgcolor: combineRgb(168, 85, 247), color: combineRgb(255, 255, 255) },
				options: [{ type: 'dropdown', id: 'effect', label: 'Effekt', default: this.effectChoices()[0].id, choices: this.effectChoices(), allowCustom: true }],
				callback: (fb) => !!(this.state.effects || []).find((e) => String(e.number) === String(fb.options.effect))?.running,
			},
			master_level: {
				name: 'Master under niveau',
				type: 'boolean',
				defaultStyle: { bgcolor: combineRgb(120, 80, 0), color: combineRgb(255, 255, 255) },
				options: [{ type: 'number', id: 'value', label: 'Under (%)', default: 100, min: 0, max: 100 }],
				callback: (fb) => (this.state.master / 255) * 100 < fb.options.value,
			},
		})

		const varDefs = [
			{ variableId: 'master', name: 'Master (%)' },
			{ variableId: 'blackout', name: 'Blackout (Til/Fra)' },
			{ variableId: 'active_scene', name: 'Aktiv scene (nummer, 0 = ingen)' },
			{ variableId: 'active_scene_name', name: 'Aktiv scene (navn)' },
			...this.state.scenes.map((s) => ({ variableId: `scene_${s.number}_name`, name: `Navn på scene ${s.number}` })),
			...(this.state.effects || []).map((e) => ({ variableId: `effect_${e.number}_name`, name: `Navn på effekt ${e.number}` })),
			{ variableId: 'effects_running', name: 'Effekter der kører (navne)' },
			...this.state.fixtures.map((f) => ({ variableId: `fixture_${f.id}_intensity`, name: `Lysstyrke: ${f.name} (%)` })),
		]
		this.setVariableDefinitions(varDefs)

		const presets = {}
		for (const s of this.state.scenes) {
			presets[`scene_${s.number}`] = {
				type: 'button',
				category: 'Scener',
				name: s.name,
				style: { text: `$(${this.label}:scene_${s.number}_name)`, size: 'auto', color: combineRgb(255, 255, 255), bgcolor: combineRgb(30, 30, 30) },
				steps: [{ down: [{ actionId: 'scene_go', options: { scene: s.number, fade: '' } }], up: [] }],
				feedbacks: [{ feedbackId: 'scene_active', options: { scene: s.number }, style: { bgcolor: hexToRgb(s.color), color: combineRgb(255, 255, 255) } }],
			}
		}
		for (const e of this.state.effects || []) {
			presets[`effect_${e.number}`] = {
				type: 'button',
				category: 'Effekter',
				name: e.name,
				style: { text: `✦ $(${this.label}:effect_${e.number}_name)`, size: 'auto', color: combineRgb(255, 255, 255), bgcolor: combineRgb(30, 30, 30) },
				steps: [{ down: [{ actionId: 'effect_control', options: { effect: e.number, mode: 'toggle' } }], up: [] }],
				feedbacks: [{ feedbackId: 'effect_running', options: { effect: e.number }, style: { bgcolor: hexToRgb(e.color), color: combineRgb(255, 255, 255) } }],
			}
		}
		presets.effects_stop = {
			type: 'button', category: 'Effekter', name: 'Stop alle effekter',
			style: { text: 'Stop\neffekter', size: '14', color: combineRgb(255, 255, 255), bgcolor: combineRgb(60, 0, 60) },
			steps: [{ down: [{ actionId: 'effect_stop_all', options: {} }], up: [] }], feedbacks: [],
		}
		presets.all_off = {
			type: 'button', category: 'Generelt', name: 'Sluk alt',
			style: { text: 'Sluk alt', size: '18', color: combineRgb(255, 255, 255), bgcolor: combineRgb(60, 0, 0) },
			steps: [{ down: [{ actionId: 'all_off', options: { fade: '' } }], up: [] }], feedbacks: [],
		}
		presets.blackout = {
			type: 'button', category: 'Generelt', name: 'Blackout',
			style: { text: 'BLACK\nOUT', size: '18', color: combineRgb(255, 255, 255), bgcolor: combineRgb(40, 40, 40) },
			steps: [{ down: [{ actionId: 'blackout', options: { mode: 'toggle' } }], up: [] }],
			feedbacks: [{ feedbackId: 'blackout_on', options: {}, style: { bgcolor: combineRgb(220, 0, 0), color: combineRgb(255, 255, 255) } }],
		}
		presets.master_up = {
			type: 'button', category: 'Generelt', name: 'Master op',
			style: { text: `Master +\n$(${this.label}:master)%`, size: '14', color: combineRgb(255, 255, 255), bgcolor: combineRgb(30, 30, 30) },
			steps: [{ down: [{ actionId: 'master_adjust', options: { value: 10 } }], up: [] }], feedbacks: [],
		}
		presets.master_down = {
			type: 'button', category: 'Generelt', name: 'Master ned',
			style: { text: `Master −\n$(${this.label}:master)%`, size: '14', color: combineRgb(255, 255, 255), bgcolor: combineRgb(30, 30, 30) },
			steps: [{ down: [{ actionId: 'master_adjust', options: { value: -10 } }], up: [] }], feedbacks: [],
		}
		for (const f of this.state.fixtures) {
			presets[`fx_${f.id}`] = {
				type: 'button', category: 'Lamper', name: f.name,
				style: { text: `${f.name}\n$(${this.label}:fixture_${f.id}_intensity)%`, size: 'auto', color: combineRgb(255, 255, 255), bgcolor: combineRgb(30, 30, 30) },
				steps: [
					{ down: [{ actionId: 'fixture_intensity', options: { fixture: String(f.id), value: 100 } }], up: [] },
					{ down: [{ actionId: 'fixture_intensity', options: { fixture: String(f.id), value: 0 } }], up: [] },
				],
				feedbacks: [{ feedbackId: 'fixture_on', options: { fixture: String(f.id) }, style: { bgcolor: combineRgb(245, 185, 66), color: combineRgb(0, 0, 0) } }],
			}
		}
		this.setPresetDefinitions(presets)
	}
}

runEntrypoint(DmxStyringInstance, [])
