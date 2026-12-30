export const demo = {
  forceOffline: false,
  lowBandwidth: false,
  cutRequested: false,
  abortCurrent: null as null | (() => void),
};

export function requestCut() {
  demo.cutRequested = true;
  demo.abortCurrent?.();
}
