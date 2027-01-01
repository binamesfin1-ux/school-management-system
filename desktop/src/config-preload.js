// Bridge for the admin configuration window.
//
// The renderer is sandboxed and never receives file paths or passwords from
// other windows. Every cryptographic operation, password check and file dialog
// stays in the main process; this bridge only forwards the narrow API below.

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('examConfig', {
  status() {
    return ipcRenderer.invoke('exam-config:status');
  },
  unlock(password) {
    return ipcRenderer.invoke('exam-config:unlock', typeof password === 'string' ? password : '');
  },
  save(payload) {
    return ipcRenderer.invoke('exam-config:save', payload && typeof payload === 'object' ? payload : {});
  },
  pickImport() {
    return ipcRenderer.invoke('exam-config:pick-import');
  },
  importFile(password) {
    return ipcRenderer.invoke('exam-config:import', {
      password: typeof password === 'string' ? password : ''
    });
  },
  exportFile() {
    return ipcRenderer.invoke('exam-config:export');
  },
  close() {
    ipcRenderer.send('exam-config:close');
  }
});
