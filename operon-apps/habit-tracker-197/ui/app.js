const TONES = [
  { id: 'accent', label: 'Accent', css: 'var(--tone-accent)' },
  { id: 'emerald', label: 'Emerald', css: 'var(--tone-emerald)' },
  { id: 'sky', label: 'Sky', css: 'var(--tone-sky)' },
  { id: 'amber', label: 'Amber', css: 'var(--tone-amber)' },
  { id: 'rose', label: 'Rose', css: 'var(--tone-rose)' },
  { id: 'violet', label: 'Violet', css: 'var(--tone-violet)' },
]

const PRESETS = [
  { name: 'Morning Walk', targetDays: 7, color: 'emerald' },
  { name: 'Read 20 min', targetDays: 5, color: 'sky' },
  { name: 'Drink 8 glasses', targetDays: 7, color: 'accent' },
  { name: 'Deep Work', targetDays: 5, color: 'violet' },
]

const DAY_LABELS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']

function pad2(value) {
  return String(value).padStart(2, '0')
}

function toDateKey(date) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`
}

function parseDateKey(key) {
  const [year, month, day] = key.split('-').map(Number)
  return new Date(year, month - 1, day, 12, 0, 0, 0)
}

function addDays(date, offset) {
  const next = new Date(date.getFullYear(), date.getMonth(), date.getDate() + offset, 12, 0, 0, 0)
  return next
}

function getToday() {
  const now = new Date()
  return new Date(now.getFullYear(), now.getMonth(), now.getDate(), 12, 0, 0, 0)
}

function getMonday(date) {
  const day = date.getDay()
  const diff = day === 0 ? -6 : 1 - day
  return addDays(date, diff)
}

function getWeekDays(weekOffset) {
  const monday = addDays(getMonday(getToday()), weekOffset * 7)
  return Array.from({ length: 7 }, (_, index) => {
    const date = addDays(monday, index)
    return {
      date,
      key: toDateKey(date),
      label: DAY_LABELS[index],
      dayNum: date.getDate(),
    }
  })
}

function formatTodayHeader(date) {
  return date.toLocaleDateString('en-US', {
    weekday: 'long',
    month: 'short',
    day: 'numeric',
  })
}

function formatWeekRange(days) {
  const first = days[0].date
  const last = days[6].date
  const sameMonth = first.getMonth() === last.getMonth() && first.getFullYear() === last.getFullYear()
  const startText = first.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
  const endText = sameMonth
    ? String(last.getDate())
    : last.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
  return `${startText} – ${endText}`
}

function getToneCss(toneId) {
  return (TONES.find((tone) => tone.id === toneId) || TONES[0]).css
}

function normalizeLogs(logs) {
  if (!Array.isArray(logs)) return []
  const valid = new Set(
    logs.filter((entry) => typeof entry === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(entry))
  )
  return Array.from(valid).sort()
}

function loadState() {
  const raw = operon.load({ version: 1, habits: [] })
  const list = Array.isArray(raw?.habits) ? raw.habits : []
  return {
    version: 1,
    habits: list
      .filter((item) => item && typeof item.name === 'string' && item.name.trim())
      .map((item) => ({
        id: typeof item.id === 'string' && item.id ? item.id : `h_${Math.random().toString(36).slice(2, 10)}`,
        name: item.name.trim(),
        color: TONES.some((tone) => tone.id === item.color) ? item.color : 'accent',
        targetDays: Math.min(7, Math.max(1, Number(item.targetDays) || 7)),
        createdAt: typeof item.createdAt === 'string' ? item.createdAt : toDateKey(getToday()),
        logs: normalizeLogs(item.logs),
      })),
  }
}

function computeStreaks(logs, todayKey) {
  if (!logs.length) return { current: 0, best: 0 }
  const logSet = new Set(logs)

  let current = 0
  let cursor = parseDateKey(todayKey)
  if (!logSet.has(todayKey)) {
    cursor = addDays(cursor, -1)
  }
  while (logSet.has(toDateKey(cursor))) {
    current += 1
    cursor = addDays(cursor, -1)
  }

  let best = 0
  let run = 0
  let prevDate = null
  for (const key of logs) {
    const currentDate = parseDateKey(key)
    if (prevDate) {
      const diffDays = Math.round((currentDate.getTime() - prevDate.getTime()) / 86400000)
      run = diffDays === 1 ? run + 1 : 1
    } else {
      run = 1
    }
    if (run > best) best = run
    prevDate = currentDate
  }

  return { current, best }
}

function createCheckIcon() {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('viewBox', '0 0 16 16')
  svg.setAttribute('aria-hidden', 'true')
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
  path.setAttribute('d', 'M3.5 8.5L6.5 11.5L12.5 4.5')
  path.setAttribute('fill', 'none')
  path.setAttribute('stroke', 'currentColor')
  path.setAttribute('stroke-width', '2')
  path.setAttribute('stroke-linecap', 'round')
  path.setAttribute('stroke-linejoin', 'round')
  svg.appendChild(path)
  return svg
}

function createFlameIcon() {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('viewBox', '0 0 16 16')
  svg.setAttribute('aria-hidden', 'true')
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
  path.setAttribute(
    'd',
    'M8.6 1.8c.2 1.9-.9 3.1-2 4.1C5.4 7 4.5 8.1 4.5 9.8A3.5 3.5 0 0 0 8 13.5a3.7 3.7 0 0 0 3.7-3.8c0-2.1-1.3-3.6-2.2-4.6-.2 1-.7 1.6-1.3 1.9.7-1.6.9-3.4.4-5.2Z'
  )
  path.setAttribute('fill', 'currentColor')
  svg.appendChild(path)
  return svg
}

function createEditIcon() {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('viewBox', '0 0 16 16')
  svg.setAttribute('aria-hidden', 'true')
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
  path.setAttribute(
    'd',
    'M11.6 2.6a1.4 1.4 0 0 1 2 2L6 12.2l-3 .8.8-3 7.8-7.4Z'
  )
  path.setAttribute('fill', 'none')
  path.setAttribute('stroke', 'currentColor')
  path.setAttribute('stroke-width', '1.4')
  path.setAttribute('stroke-linecap', 'round')
  path.setAttribute('stroke-linejoin', 'round')
  svg.appendChild(path)
  return svg
}

const state = loadState()
let weekOffset = 0
let selectedColorIndex = 0
let selectedHabitId = null
let editingHabitId = null
let confirmingDeleteId = null

const todayLabelEl = document.getElementById('today-label')
const weekRangeEl = document.getElementById('week-range')
const prevWeekBtn = document.getElementById('prev-week')
const nextWeekBtn = document.getElementById('next-week')
const jumpTodayBtn = document.getElementById('jump-today')

const metricTodayEl = document.getElementById('metric-today')
const metricTodaySubEl = document.getElementById('metric-today-sub')
const metricWeeklyEl = document.getElementById('metric-weekly')
const metricWeeklySubEl = document.getElementById('metric-weekly-sub')
const metricStreakEl = document.getElementById('metric-streak')
const metricStreakSubEl = document.getElementById('metric-streak-sub')

const weeklySummaryEl = document.getElementById('weekly-summary')
const weeklyChartEl = document.getElementById('weekly-chart')

const addFormEl = document.getElementById('add-form')
const colorTriggerBtn = document.getElementById('color-trigger')
const colorDotEl = document.getElementById('color-dot')
const habitInputEl = document.getElementById('habit-input')
const habitTargetEl = document.getElementById('habit-target')

const habitsCountEl = document.getElementById('habits-count')
const emptyStateEl = document.getElementById('empty-state')
const presetRowEl = document.getElementById('preset-row')
const habitListEl = document.getElementById('habit-list')

function persist() {
  operon.save(state)
}

function syncContext(habit) {
  const todayKey = toDateKey(getToday())
  const days = getWeekDays(weekOffset)
  const dayKeys = new Set(days.map((day) => day.key))
  const totalHabits = state.habits.length
  const completedToday = state.habits.filter((item) => item.logs.includes(todayKey)).length

  const payload = {
    today: todayKey,
    totalHabits,
    completedToday,
    weekRange: formatWeekRange(days),
  }

  if (habit) {
    const streaks = computeStreaks(habit.logs, todayKey)
    const weekCheckins = habit.logs.filter((key) => dayKeys.has(key)).length
    payload.selectedHabit = {
      id: habit.id,
      name: habit.name,
      targetDays: habit.targetDays,
      weekCheckins,
      currentStreak: streaks.current,
      bestStreak: streaks.best,
    }
  }

  operon.context(payload).catch(() => {})
}

function addHabit(name, targetDays = 7, color = TONES[selectedColorIndex].id) {
  const trimmed = name.trim()
  if (!trimmed) return null
  const habit = {
    id: `h_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    name: trimmed,
    color: TONES.some((tone) => tone.id === color) ? color : 'accent',
    targetDays: Math.min(7, Math.max(1, Number(targetDays) || 7)),
    createdAt: toDateKey(getToday()),
    logs: [],
  }
  state.habits.unshift(habit)
  selectedHabitId = habit.id
  persist()
  syncContext(habit)
  render()
  return habit
}

function toggleCheckIn(habitId, dateKey) {
  const todayKey = toDateKey(getToday())
  if (dateKey > todayKey) return
  const habit = state.habits.find((item) => item.id === habitId)
  if (!habit) return

  const index = habit.logs.indexOf(dateKey)
  if (index >= 0) {
    habit.logs.splice(index, 1)
  } else {
    habit.logs.push(dateKey)
    habit.logs.sort()
  }
  selectedHabitId = habit.id
  persist()
  syncContext(habit)
  render()
}

function deleteHabit(habitId) {
  const index = state.habits.findIndex((item) => item.id === habitId)
  if (index < 0) return
  state.habits.splice(index, 1)
  if (selectedHabitId === habitId) selectedHabitId = null
  if (editingHabitId === habitId) editingHabitId = null
  if (confirmingDeleteId === habitId) confirmingDeleteId = null
  persist()
  syncContext(null)
  render()
}

function renderColorTrigger() {
  const tone = TONES[selectedColorIndex]
  colorDotEl.style.background = tone.css
  colorTriggerBtn.title = `Color: ${tone.label} (click to cycle)`
}

function renderPresets() {
  presetRowEl.replaceChildren()
  for (const preset of PRESETS) {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'preset-chip'
    const dot = document.createElement('span')
    dot.className = 'preset-dot'
    dot.style.background = getToneCss(preset.color)
    const label = document.createElement('span')
    label.textContent = preset.name
    button.append(dot, label)
    button.onclick = () => addHabit(preset.name, preset.targetDays, preset.color)
    presetRowEl.appendChild(button)
  }
}

function render() {
  const today = getToday()
  const todayKey = toDateKey(today)
  const days = getWeekDays(weekOffset)
  const dayKeySet = new Set(days.map((day) => day.key))
  const totalHabits = state.habits.length

  todayLabelEl.textContent = formatTodayHeader(today)
  weekRangeEl.textContent = formatWeekRange(days)
  nextWeekBtn.disabled = weekOffset >= 0
  jumpTodayBtn.hidden = weekOffset === 0

  // Today summary
  const doneToday = state.habits.filter((habit) => habit.logs.includes(todayKey)).length
  metricTodayEl.textContent = `${doneToday} / ${totalHabits}`
  if (totalHabits === 0) {
    metricTodaySubEl.textContent = 'Add a habit to begin'
  } else if (doneToday === totalHabits) {
    metricTodaySubEl.textContent = 'All habits completed'
  } else {
    const remaining = totalHabits - doneToday
    metricTodaySubEl.textContent = `${remaining} remaining today`
  }

  // Weekly rate & streaks
  let weeklyCheckIns = 0
  let weeklyCapped = 0
  let weeklyTargetTotal = 0
  let bestOverallStreak = 0
  let bestActiveStreak = 0

  const habitStats = new Map()
  for (const habit of state.habits) {
    const weekCount = habit.logs.filter((key) => dayKeySet.has(key)).length
    const streaks = computeStreaks(habit.logs, todayKey)
    habitStats.set(habit.id, { weekCount, streaks })

    weeklyCheckIns += weekCount
    weeklyCapped += Math.min(weekCount, habit.targetDays)
    weeklyTargetTotal += habit.targetDays

    if (streaks.best > bestOverallStreak) bestOverallStreak = streaks.best
    if (streaks.current > bestActiveStreak) bestActiveStreak = streaks.current
  }

  const weeklyRate = weeklyTargetTotal > 0 ? Math.round((weeklyCapped / weeklyTargetTotal) * 100) : 0
  metricWeeklyEl.textContent = `${weeklyRate}%`
  metricWeeklySubEl.textContent = `${weeklyCheckIns} of ${weeklyTargetTotal} check-ins`

  metricStreakEl.textContent = `${bestOverallStreak}d`
  metricStreakSubEl.textContent = `Active: ${bestActiveStreak}d`

  weeklySummaryEl.textContent = totalHabits > 0
    ? `${weeklyCheckIns} check-ins · ${weeklyRate}% of goal`
    : 'No habits tracked yet'

  // Weekly bar chart
  weeklyChartEl.replaceChildren()
  for (const day of days) {
    const completed = state.habits.filter((habit) => habit.logs.includes(day.key)).length
    const pct = totalHabits > 0 ? Math.round((completed / totalHabits) * 100) : 0
    const isToday = day.key === todayKey
    const isFuture = day.key > todayKey

    const col = document.createElement('div')
    col.className = 'day-col'
    col.setAttribute('role', 'listitem')
    if (isToday) col.classList.add('is-today')
    if (isFuture) col.classList.add('is-future')
    if (totalHabits > 0 && completed === totalHabits) col.classList.add('is-complete')
    col.title = `${day.label} ${day.dayNum}: ${completed}/${totalHabits} (${pct}%)`

    const track = document.createElement('div')
    track.className = 'bar-track'
    const fill = document.createElement('div')
    fill.className = 'bar-fill'
    fill.style.height = completed > 0 ? `${Math.max(14, pct)}%` : '0%'
    track.appendChild(fill)

    const nameEl = document.createElement('span')
    nameEl.className = 'day-name'
    nameEl.textContent = day.label

    const dateEl = document.createElement('span')
    dateEl.className = 'day-date'
    dateEl.textContent = String(day.dayNum)

    const ratioEl = document.createElement('span')
    ratioEl.className = 'day-ratio'
    ratioEl.textContent = totalHabits > 0 ? `${completed}/${totalHabits}` : '–'

    col.append(track, nameEl, dateEl, ratioEl)
    weeklyChartEl.appendChild(col)
  }

  // Habits list
  habitsCountEl.textContent = totalHabits === 1 ? '1 habit' : `${totalHabits} habits`
  emptyStateEl.hidden = totalHabits > 0
  habitListEl.replaceChildren()

  for (const habit of state.habits) {
    const { weekCount, streaks } = habitStats.get(habit.id)
    const isDoneToday = habit.logs.includes(todayKey)
    const logSet = new Set(habit.logs)

    const card = document.createElement('li')
    card.className = 'habit-card'
    card.style.setProperty('--habit-color', getToneCss(habit.color))
    if (selectedHabitId === habit.id) card.classList.add('is-selected')

    // Top row
    const top = document.createElement('div')
    top.className = 'habit-top'

    const checkBtn = document.createElement('button')
    checkBtn.type = 'button'
    checkBtn.className = `check-today${isDoneToday ? ' is-done' : ''}`
    checkBtn.setAttribute('aria-pressed', String(isDoneToday))
    checkBtn.setAttribute('aria-label', isDoneToday ? `Undo today for ${habit.name}` : `Check in today for ${habit.name}`)
    checkBtn.title = isDoneToday ? 'Completed today' : 'Check in today'
    checkBtn.appendChild(createCheckIcon())
    checkBtn.onclick = () => toggleCheckIn(habit.id, todayKey)

    const info = document.createElement('div')
    info.className = 'habit-info'
    info.onclick = () => {
      selectedHabitId = habit.id
      syncContext(habit)
      render()
    }

    const nameEl = document.createElement('div')
    nameEl.className = 'habit-name'
    nameEl.textContent = habit.name

    const metaEl = document.createElement('div')
    metaEl.className = 'habit-meta'
    const weekMeta = document.createElement('span')
    weekMeta.textContent = `${weekCount}/${habit.targetDays} this week`
    const bestMeta = document.createElement('span')
    bestMeta.textContent = `Best ${streaks.best}d`
    metaEl.append(weekMeta, document.createTextNode('·'), bestMeta)

    info.append(nameEl, metaEl)

    const badges = document.createElement('div')
    badges.className = 'habit-badges'
    const streakPill = document.createElement('span')
    streakPill.className = `streak-pill${streaks.current > 0 ? ' is-active' : ''}`
    streakPill.title = `Current streak: ${streaks.current} days · Best: ${streaks.best} days`
    streakPill.append(createFlameIcon(), document.createTextNode(`${streaks.current}d`))
    badges.appendChild(streakPill)

    const actions = document.createElement('div')
    actions.className = 'habit-actions'
    const editBtn = document.createElement('button')
    editBtn.type = 'button'
    editBtn.className = 'icon-btn'
    editBtn.setAttribute('aria-label', `Edit ${habit.name}`)
    editBtn.title = 'Edit habit'
    editBtn.appendChild(createEditIcon())
    editBtn.onclick = () => {
      editingHabitId = editingHabitId === habit.id ? null : habit.id
      confirmingDeleteId = null
      render()
    }
    actions.appendChild(editBtn)

    top.append(checkBtn, info, badges, actions)
    card.appendChild(top)

    // 7-day check-in grid
    const grid = document.createElement('div')
    grid.className = 'week-grid'
    for (const day of days) {
      const done = logSet.has(day.key)
      const isFuture = day.key > todayKey
      const isToday = day.key === todayKey

      const cell = document.createElement('button')
      cell.type = 'button'
      cell.className = 'day-cell'
      if (done) cell.classList.add('is-done')
      if (isToday) cell.classList.add('is-today')
      cell.disabled = isFuture
      cell.setAttribute('aria-pressed', String(done))
      cell.setAttribute('aria-label', `${habit.name}, ${day.label} ${day.dayNum}, ${done ? 'completed' : 'not completed'}`)
      cell.onclick = () => toggleCheckIn(habit.id, day.key)

      const cellDay = document.createElement('span')
      cellDay.className = 'cell-day'
      cellDay.textContent = day.label

      const cellMark = document.createElement('span')
      cellMark.className = 'cell-mark'
      if (done) {
        cellMark.appendChild(createCheckIcon())
      } else {
        cellMark.textContent = String(day.dayNum)
      }

      cell.append(cellDay, cellMark)
      grid.appendChild(cell)
    }
    card.appendChild(grid)

    // Inline editor
    if (editingHabitId === habit.id) {
      const drawer = document.createElement('form')
      drawer.className = 'edit-drawer'

      let draftColor = habit.color

      const row = document.createElement('div')
      row.className = 'edit-row'

      const editInput = document.createElement('input')
      editInput.type = 'text'
      editInput.className = 'edit-input'
      editInput.value = habit.name
      editInput.maxLength = 60
      editInput.required = true
      editInput.setAttribute('aria-label', 'Edit habit name')

      const editTarget = document.createElement('select')
      editTarget.className = 'target-select'
      editTarget.setAttribute('aria-label', 'Edit weekly goal')
      for (let d = 7; d >= 1; d -= 1) {
        const option = document.createElement('option')
        option.value = String(d)
        option.textContent = d === 7 ? 'Daily' : `${d}d / wk`
        if (d === habit.targetDays) option.selected = true
        editTarget.appendChild(option)
      }

      const palette = document.createElement('div')
      palette.className = 'color-palette'
      const swatchButtons = []
      for (const tone of TONES) {
        const swatch = document.createElement('button')
        swatch.type = 'button'
        swatch.className = `swatch${tone.id === draftColor ? ' is-active' : ''}`
        swatch.style.background = tone.css
        swatch.setAttribute('aria-label', tone.label)
        swatch.onclick = () => {
          draftColor = tone.id
          for (const btn of swatchButtons) btn.classList.remove('is-active')
          swatch.classList.add('is-active')
        }
        swatchButtons.push(swatch)
        palette.appendChild(swatch)
      }

      row.append(editInput, editTarget, palette)

      const footer = document.createElement('div')
      footer.className = 'edit-footer'

      const deleteBtn = document.createElement('button')
      deleteBtn.type = 'button'
      deleteBtn.className = 'ghost-btn danger-btn'
      deleteBtn.textContent = confirmingDeleteId === habit.id ? 'Confirm delete' : 'Delete'
      deleteBtn.onclick = () => {
        if (confirmingDeleteId === habit.id) {
          deleteHabit(habit.id)
        } else {
          confirmingDeleteId = habit.id
          render()
        }
      }

      const saveGroup = document.createElement('div')
      saveGroup.className = 'edit-save-group'

      const cancelBtn = document.createElement('button')
      cancelBtn.type = 'button'
      cancelBtn.className = 'ghost-btn'
      cancelBtn.textContent = 'Cancel'
      cancelBtn.onclick = () => {
        editingHabitId = null
        confirmingDeleteId = null
        render()
      }

      const saveBtn = document.createElement('button')
      saveBtn.type = 'submit'
      saveBtn.className = 'small-primary-btn'
      saveBtn.textContent = 'Save'

      saveGroup.append(cancelBtn, saveBtn)
      footer.append(deleteBtn, saveGroup)

      drawer.onsubmit = (event) => {
        event.preventDefault()
        const updatedName = editInput.value.trim()
        if (!updatedName) return
        habit.name = updatedName
        habit.targetDays = Math.min(7, Math.max(1, Number(editTarget.value) || 7))
        habit.color = draftColor
        editingHabitId = null
        confirmingDeleteId = null
        persist()
        syncContext(habit)
        render()
      }

      drawer.append(row, footer)
      card.appendChild(drawer)
    }

    habitListEl.appendChild(card)
  }
}

colorTriggerBtn.onclick = () => {
  selectedColorIndex = (selectedColorIndex + 1) % TONES.length
  renderColorTrigger()
}

prevWeekBtn.onclick = () => {
  weekOffset -= 1
  render()
}

nextWeekBtn.onclick = () => {
  if (weekOffset < 0) {
    weekOffset += 1
    render()
  }
}

jumpTodayBtn.onclick = () => {
  weekOffset = 0
  render()
}

addFormEl.onsubmit = (event) => {
  event.preventDefault()
  const name = habitInputEl.value.trim()
  if (!name) return
  const targetDays = Number(habitTargetEl.value) || 7
  addHabit(name, targetDays, TONES[selectedColorIndex].id)
  habitInputEl.value = ''
  selectedColorIndex = (selectedColorIndex + 1) % TONES.length
  renderColorTrigger()
}

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && editingHabitId) {
    editingHabitId = null
    confirmingDeleteId = null
    render()
  }
})

renderColorTrigger()
renderPresets()
render()
syncContext(null)
