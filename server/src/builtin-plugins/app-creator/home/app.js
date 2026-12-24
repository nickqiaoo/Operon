const input = document.querySelector('textarea')
for (const button of document.querySelectorAll('[data-example]')) {
  button.onclick = () => {
    input.value = 'Build ' + button.dataset.example + '.'
    input.focus()
  }
}
document.querySelector('form').onsubmit = async (event) => {
  event.preventDefault()
  if (!input.value.trim()) return
  try {
    await operon.message(
      'Use App Creator to build and test a local MCP App in the side panel. ' + input.value.trim(),
      'new',
    )
  } catch (error) {
    document.querySelector('[role=alert]').textContent = error.message
  }
}
