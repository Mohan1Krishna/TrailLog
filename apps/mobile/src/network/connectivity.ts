import NetInfo from "@react-native-community/netinfo";

export function subscribeOnline(onChange: (online: boolean) => void) {
  return NetInfo.addEventListener((state) => {
    onChange(Boolean(state.isConnected && state.isInternetReachable !== false));
  });
}
