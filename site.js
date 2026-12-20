const button = document.querySelector('#copy-prompt');
const prompt = document.querySelector('#install-prompt');
const status = document.querySelector('#copy-message');

button.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(prompt.value);
    status.textContent = '已复制，可以发给 Agent。';
  } catch {
    prompt.focus();
    prompt.select();
    const copied = document.execCommand('copy');
    status.textContent = copied ? '已复制，可以发给 Agent。' : '提示词已选中，按 ⌘C 或 Ctrl+C 复制。';
  }
});
