document.querySelector('h1').textContent = document.title
const items = operon.load([])
const list = document.querySelector('ul')
const form = document.querySelector('form')
function render() {
  list.replaceChildren()
  for (const item of items) {
    const label = document.createElement('label')
    const check = document.createElement('input')
    check.type = 'checkbox'
    check.checked = item.done
    check.onchange = () => {
      item.done = check.checked
      operon.save(items)
      operon.context({ item })
    }
    label.append(check, item.text)
    list.appendChild(document.createElement('li')).append(label)
  }
}
form.onsubmit = (event) => {
  event.preventDefault()
  const text = form.querySelector('input').value.trim()
  if (!text) return
  items.push({ text, done: false })
  operon.save(items)
  form.reset()
  render()
}
render()
