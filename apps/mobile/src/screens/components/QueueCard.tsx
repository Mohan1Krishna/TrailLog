import { Image, Pressable, Text, View } from "react-native";
import type { QueueItem } from "../../queue/types";
import { formatBytes } from "../../upload/formatBytes";
import { styles } from "../styles";

type Props = {
  item: QueueItem;
  onRetry: (item: QueueItem) => void;
};

export function QueueCard({ item, onRetry }: Props) {
  const pct =
    item.compressedBytes > 0
      ? Math.min(100, Math.round((item.bytesSent / item.compressedBytes) * 100))
      : 0;
  return (
    <View style={styles.card}>
      <Image source={{ uri: item.compressedUri }} style={styles.thumb} />
      <View style={{ flex: 1 }}>
        <Text style={styles.cardTitle}>{item.caption || "(no caption)"}</Text>
        <Text style={styles.cardMeta}>
          {item.status}
          {item.status === "uploading" || (item.status === "queued" && item.bytesSent > 0)
            ? ` ${pct}%`
            : ""}
        </Text>
        <Text style={styles.cardMeta}>
          {formatBytes(item.originalBytes)} → {formatBytes(item.compressedBytes)}
        </Text>
        {item.lastError ? <Text style={styles.error}>{item.lastError}</Text> : null}
        {item.status === "failed" ? (
          <Pressable onPress={() => onRetry(item)}>
            <Text style={styles.retry}>Tap to retry</Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}
