import { Pressable, Text, View } from "react-native";
import { formatBytes } from "../../upload/formatBytes";
import { TOXIPROXY_CONNECT } from "../../toxiproxy";
import { styles } from "../styles";

type Props = {
  connectionLabel: string;
  speedBps: number;
  sessionBytes: number;
  retryCount: number;
  useToxiproxy: boolean;
  showToxiproxyToggle: boolean;
  onToggleToxiproxy: () => void;
};

export function NetworkPanel({
  connectionLabel,
  speedBps,
  sessionBytes,
  retryCount,
  useToxiproxy,
  showToxiproxyToggle,
  onToggleToxiproxy,
}: Props) {
  return (
    <View style={styles.panel}>
      <Text style={styles.panelTitle}>Network</Text>
      <Text style={styles.panelLine}>Status: {connectionLabel}</Text>
      <Text style={styles.panelLine}>
        Speed: {speedBps > 0 ? `${formatBytes(speedBps)}/s` : "idle"}
      </Text>
      <Text style={styles.panelLine}>Bytes sent: {formatBytes(sessionBytes)}</Text>
      <Text style={styles.panelLine}>Retries: {retryCount}</Text>
      {showToxiproxyToggle ? (
        <>
          <Text style={styles.panelLine}>
            Route: {useToxiproxy ? TOXIPROXY_CONNECT : "Railway direct"}
          </Text>
          <Pressable
            style={useToxiproxy ? styles.routeOnButton : styles.routeButton}
            onPress={onToggleToxiproxy}
          >
            <Text style={useToxiproxy ? styles.primaryButtonText : styles.routeButtonText}>
              {useToxiproxy ? "Using Toxiproxy" : "Use Toxiproxy"}
            </Text>
          </Pressable>
        </>
      ) : null}
    </View>
  );
}
