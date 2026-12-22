const { dispatch } = require(`../native/avi-computer-win32-${process.arch}.node`);
let idle;
process.parentPort.on('message', ({ data }) => {
  try {
    const value = dispatch(...data);
    if (data[0] === 'capture') {
      clearTimeout(idle);
      idle = setTimeout(() => dispatch('closeCapture'), 1500);
    }
    process.parentPort.postMessage({ value });
  } catch (error) {
    process.parentPort.postMessage({ error: error.message });
  }
});
