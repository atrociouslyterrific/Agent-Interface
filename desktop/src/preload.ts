/** The small bridge between the app window and the app itself. */
import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('agentHub', {
  hubState: () => ipcRenderer.invoke('hub:state'),
  toolStatus: () => ipcRenderer.invoke('tools:status'),
  connect: (id: string) => ipcRenderer.invoke('tools:connect', id),
  openExternal: (url: string) => ipcRenderer.invoke('open:external', url),
});
