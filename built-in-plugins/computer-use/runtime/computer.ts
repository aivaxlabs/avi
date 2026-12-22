type WindowInfo = { id: number; pid: number; name: string; title: string };
type Locator = { role: string; name?: string };
type Region = { x: number; y: number; width: number; height: number };
type ElementInfo = Locator & { ref: string; enabled: boolean };
type Observation = { elements: ElementInfo[]; truncated: boolean };
type Capability = { accessibility: boolean; windowCapture: boolean; reason?: string };
type ComputerRequest = (message: string) => Promise<string>;

function createComputer(request: ComputerRequest) {
  async function call<T>(operation: string, args: object = {}): Promise<T> {
    const response = JSON.parse(await request(JSON.stringify({ operation, ...args })));
    if (response.error) throw new Error(response.error);
    return response.value;
  }

  const windows = () => call<WindowInfo[]>('windows');
  function window(id: number) {
    const target = (operation: string, args: object = {}) => call(operation, { id, ...args });
    return {
      id,
      focus: () => target('focus'),
      snapshot: () => call<Observation>('snapshot', { id }),
      screenshot: (region?: Region) => target('capture', { region }),
      click: (ref: string) => target('click', { ref }),
      fill: (ref: string, text: string) => target('fill', { ref, text }),
      press: (text: string) => target('key', { text }),
      type: (text: string) => target('type', { text }),
      waitFor: ({ role, name, timeout }: Locator & { timeout?: number }) =>
        call<ElementInfo>('waitFor', { id, role, name, timeout }),
      getByRole(role: string, { name }: { name?: string } = {}) {
        return {
          click: () => target('click', { role, name }),
          fill: (text: string) => target('fill', { role, name, text }),
        };
      },
    };
  }

  return {
    capabilities: () => call<Capability>('capabilities'),
    windows,
    window,
    app(name: string) {
      return {
        async mainWindow() {
          const matches = (await windows()).filter(item => item.name.toLowerCase() === name.toLowerCase());
          if (matches.length !== 1) throw new Error('Expected one matching window. Inspect computer.windows().');
          return window(matches[0].id);
        },
      };
    },
    screenshot: (monitor_id: string) => call('screenshot', { monitor_id }),
    action: (action: object) => call('action', { action }),
  };
}
