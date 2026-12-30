import { StatusBar } from "expo-status-bar";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Image,
  Modal,
  Pressable,
  SafeAreaView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import * as ImagePicker from "expo-image-picker";
import * as Crypto from "expo-crypto";
import NetInfo from "@react-native-community/netinfo";
import { DEFAULT_API_URL } from "./src/config";
import {
  RAILWAY_API_URL,
  TOXIPROXY_API_URL,
  TOXIPROXY_CONNECT,
  setToxiproxyEnabled,
  setToxiproxySpeed,
} from "./src/toxiproxy";
import { formatBytes, persistAndCompress } from "./src/compress";
import { insertQueueItem, listQueue, updateQueueItem } from "./src/db";
import type { QueueItem } from "./src/types";
import { uploadWithRetry } from "./src/uploader";

export default function App() {
  const [caption, setCaption] = useState("");
  const [preview, setPreview] = useState<string | null>(null);
  const [sizes, setSizes] = useState<{ original: number; compressed: number } | null>(null);
  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [useToxiproxy, setUseToxiproxy] = useState(false);
  const [speedPrompt, setSpeedPrompt] = useState(false);
  const [speedInput, setSpeedInput] = useState("12");
  const apiUrl = useToxiproxy ? TOXIPROXY_API_URL : DEFAULT_API_URL || RAILWAY_API_URL;
  const [online, setOnline] = useState(true);
  const [serverOk, setServerOk] = useState(false);
  const [busy, setBusy] = useState(false);
  const [speedBps, setSpeedBps] = useState(0);
  const [sessionBytes, setSessionBytes] = useState(0);
  const [retryCount, setRetryCount] = useState(0);
  const workerLock = useRef(false);
  const stopRef = useRef(false);
  const lastProgress = useRef<{ t: number; bytes: number }>({ t: Date.now(), bytes: 0 });

  const refreshQueue = useCallback(async () => {
    const items = await listQueue();
    setQueue(items);
    setRetryCount(items.reduce((sum, item) => sum + item.retryCount, 0));
  }, []);

  const pingServer = useCallback(async (url: string) => {
    if (!url) {
      setServerOk(false);
      return false;
    }
    try {
      const response = await fetch(`${url.replace(/\/$/, "")}/health`);
      const ok = response.ok;
      setServerOk(ok);
      return ok;
    } catch {
      setServerOk(false);
      return false;
    }
  }, []);

  const drainQueue = useCallback(async () => {
    if (workerLock.current) return;
    workerLock.current = true;
    stopRef.current = false;
    try {
      while (!stopRef.current) {
        const items = await listQueue();
        const next = items.find(
          (item) => item.status === "queued" || item.status === "uploading"
        );
        if (!next) break;
        const healthy = online && (await pingServer(apiUrl));
        if (!healthy) break;
        try {
          await uploadWithRetry(
            next,
            apiUrl.replace(/\/$/, ""),
            ({ bytesSent }) => {
              const now = Date.now();
              const dt = Math.max(1, now - lastProgress.current.t) / 1000;
              const delta = Math.max(0, bytesSent - lastProgress.current.bytes);
              setSpeedBps(delta / dt);
              setSessionBytes((value) => value + delta);
              lastProgress.current = { t: now, bytes: bytesSent };
              void refreshQueue();
            },
            () => stopRef.current
          );
        } catch {
          // Item is marked failed or queued by the uploader.
        }
        lastProgress.current = { t: Date.now(), bytes: 0 };
        setSpeedBps(0);
        await refreshQueue();
      }
    } finally {
      workerLock.current = false;
    }
  }, [apiUrl, online, pingServer, refreshQueue]);

  useEffect(() => {
    (async () => {
      await refreshQueue();
      await pingServer(apiUrl);
    })();
  }, [apiUrl, pingServer, refreshQueue]);

  useEffect(() => {
    const sub = NetInfo.addEventListener((state) => {
      setOnline(Boolean(state.isConnected && state.isInternetReachable !== false));
    });
    return () => sub();
  }, []);

  useEffect(() => {
    const id = setInterval(() => {
      void pingServer(apiUrl);
      void drainQueue();
    }, 5000);
    void drainQueue();
    return () => clearInterval(id);
  }, [apiUrl, drainQueue, pingServer]);

  const onPicked = async (uri: string) => {
    setBusy(true);
    try {
      const photoId = Crypto.randomUUID();
      const stored = await persistAndCompress(uri, photoId);
      const now = new Date().toISOString();
      await insertQueueItem({
        photoId,
        caption: caption.trim(),
        originalUri: stored.originalUri,
        compressedUri: stored.compressedUri,
        originalBytes: stored.originalBytes,
        compressedBytes: stored.compressedBytes,
        sha256: stored.sha256,
        status: "queued",
        bytesSent: 0,
        retryCount: 0,
        uploadUrl: null,
        lastError: null,
        createdAt: now,
        updatedAt: now,
      });
      setPreview(stored.compressedUri);
      setSizes({ original: stored.originalBytes, compressed: stored.compressedBytes });
      setCaption("");
      await refreshQueue();
      void drainQueue();
    } catch (error) {
      Alert.alert("Could not queue photo", error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const takePhoto = async () => {
    const permission = await ImagePicker.requestCameraPermissionsAsync();
    if (!permission.granted) {
      Alert.alert("Camera permission needed");
      return;
    }
    const result = await ImagePicker.launchCameraAsync({ quality: 1 });
    if (!result.canceled && result.assets[0]?.uri) {
      await onPicked(result.assets[0].uri);
    }
  };

  const pickPhoto = async () => {
    const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!permission.granted) {
      Alert.alert("Photo library permission needed");
      return;
    }
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ["images"],
      quality: 1,
    });
    if (!result.canceled && result.assets[0]?.uri) {
      await onPicked(result.assets[0].uri);
    }
  };

  const retryFailed = async (item: QueueItem) => {
    await updateQueueItem(item.photoId, { status: "queued", lastError: null });
    await refreshQueue();
    void drainQueue();
  };

  const connectionLabel = useMemo(() => {
    if (!online) return "Offline";
    return serverOk ? "Online" : "Server unreachable";
  }, [online, serverOk]);

  return (
    <SafeAreaView style={styles.safe}>
      <StatusBar style="light" />
      <FlatList
        data={queue}
        keyExtractor={(item) => item.photoId}
        ListHeaderComponent={
          <View>
            <Text style={styles.title}>TrailLog</Text>
            <Text style={styles.subtitle}>Capture, compress, queue, upload.</Text>

            <View style={styles.panel}>
              <Text style={styles.panelTitle}>Network</Text>
              <Text style={styles.panelLine}>Status: {connectionLabel}</Text>
              <Text style={styles.panelLine}>
                Speed: {speedBps > 0 ? `${formatBytes(speedBps)}/s` : "idle"}
              </Text>
              <Text style={styles.panelLine}>Bytes sent: {formatBytes(sessionBytes)}</Text>
              <Text style={styles.panelLine}>Retries: {retryCount}</Text>
              <Text style={styles.panelLine}>
                Route: {useToxiproxy ? TOXIPROXY_CONNECT : "Railway direct"}
              </Text>
              <Pressable
                style={useToxiproxy ? styles.routeOnButton : styles.routeButton}
                onPress={() => {
                  if (useToxiproxy) {
                    setToxiproxyEnabled(false);
                    setUseToxiproxy(false);
                    void setToxiproxySpeed(0).catch(() => undefined);
                    return;
                  }
                  setSpeedPrompt(true);
                }}
              >
                <Text style={useToxiproxy ? styles.primaryButtonText : styles.routeButtonText}>
                  {useToxiproxy ? "Using Toxiproxy" : "Use Toxiproxy"}
                </Text>
              </Pressable>
            </View>

            <View style={styles.panel}>
              <Text style={styles.panelTitle}>New photo</Text>
              <TextInput
                value={caption}
                onChangeText={setCaption}
                placeholder="Short caption"
                placeholderTextColor="#8a8178"
                style={styles.input}
              />
              <View style={styles.row}>
                <Pressable style={styles.primaryButton} onPress={() => void takePhoto()}>
                  <Text style={styles.primaryButtonText}>Take photo</Text>
                </Pressable>
                <Pressable style={styles.primaryButton} onPress={() => void pickPhoto()}>
                  <Text style={styles.primaryButtonText}>Pick photo</Text>
                </Pressable>
              </View>
              {busy ? <ActivityIndicator color="#1F4D3A" style={{ marginTop: 12 }} /> : null}
              {preview ? <Image source={{ uri: preview }} style={styles.preview} /> : null}
              {sizes ? (
                <Text style={styles.sizes}>
                  Original {formatBytes(sizes.original)} → compressed {formatBytes(sizes.compressed)}
                </Text>
              ) : null}
            </View>

            <Text style={styles.queueTitle}>Queue</Text>
          </View>
        }
        renderItem={({ item }) => {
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
                  {item.status === "uploading" ? ` ${pct}%` : ""}
                </Text>
                <Text style={styles.cardMeta}>
                  {formatBytes(item.originalBytes)} → {formatBytes(item.compressedBytes)}
                </Text>
                {item.lastError ? <Text style={styles.error}>{item.lastError}</Text> : null}
                {item.status === "failed" ? (
                  <Pressable onPress={() => void retryFailed(item)}>
                    <Text style={styles.retry}>Tap to retry</Text>
                  </Pressable>
                ) : null}
              </View>
            </View>
          );
        }}
        ListEmptyComponent={<Text style={styles.empty}>No photos queued yet.</Text>}
        contentContainerStyle={styles.content}
      />
      <Modal visible={speedPrompt} transparent animationType="fade">
        <View style={styles.promptBackdrop}>
          <View style={styles.promptCard}>
            <Text style={styles.panelTitle}>Network speed</Text>
            <Text style={styles.panelLine}>Enter the Toxiproxy speed in KB/s.</Text>
            <TextInput
              value={speedInput}
              onChangeText={setSpeedInput}
              keyboardType="number-pad"
              placeholder="KB/s"
              placeholderTextColor="#8a8178"
              style={styles.input}
            />
            <View style={styles.row}>
              <Pressable
                style={styles.promptCancel}
                onPress={() => setSpeedPrompt(false)}
              >
                <Text style={styles.routeButtonText}>Cancel</Text>
              </Pressable>
              <Pressable
                style={styles.promptApply}
                onPress={() => {
                  const rate = Number(speedInput);
                  if (!Number.isFinite(rate) || rate <= 0) {
                    Alert.alert("Enter a speed greater than 0 KB/s");
                    return;
                  }
                  void (async () => {
                    try {
                      await setToxiproxySpeed(rate);
                      setToxiproxyEnabled(true);
                      setUseToxiproxy(true);
                      setSpeedPrompt(false);
                    } catch (error) {
                      Alert.alert(
                        "Could not set Toxiproxy speed",
                        error instanceof Error ? error.message : String(error)
                      );
                    }
                  })();
                }}
              >
                <Text style={styles.primaryButtonText}>Apply</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: "#16382b" },
  content: { padding: 16, paddingBottom: 40, backgroundColor: "#f4efe6", minHeight: "100%" },
  title: { fontSize: 32, fontWeight: "700", color: "#16382b" },
  subtitle: { color: "#5b5146", marginBottom: 16 },
  panel: {
    backgroundColor: "white",
    borderRadius: 14,
    padding: 14,
    marginBottom: 14,
  },
  panelTitle: { fontSize: 16, fontWeight: "700", marginBottom: 8, color: "#16382b" },
  panelLine: { color: "#3d3832", marginBottom: 4 },
  input: {
    borderWidth: 1,
    borderColor: "#d7cfc4",
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    marginTop: 8,
    color: "#1f1a14",
    backgroundColor: "#fff",
  },
  row: { flexDirection: "row", gap: 10, marginTop: 12 },
  primaryButton: {
    flex: 1,
    backgroundColor: "#1F4D3A",
    paddingVertical: 12,
    borderRadius: 10,
    alignItems: "center",
  },
  primaryButtonText: { color: "white", fontWeight: "700" },
  routeButton: {
    borderWidth: 1,
    borderColor: "#1F4D3A",
    paddingVertical: 10,
    borderRadius: 10,
    alignItems: "center",
    marginTop: 10,
  },
  routeButtonText: { color: "#1F4D3A", fontWeight: "700" },
  routeOnButton: {
    backgroundColor: "#1F4D3A",
    paddingVertical: 10,
    borderRadius: 10,
    alignItems: "center",
    marginTop: 10,
  },
  promptBackdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.45)",
    justifyContent: "center",
    padding: 24,
  },
  promptCard: {
    backgroundColor: "white",
    borderRadius: 14,
    padding: 16,
  },
  promptCancel: {
    flex: 1,
    borderWidth: 1,
    borderColor: "#1F4D3A",
    paddingVertical: 10,
    borderRadius: 10,
    alignItems: "center",
  },
  promptApply: {
    flex: 1,
    backgroundColor: "#1F4D3A",
    paddingVertical: 10,
    borderRadius: 10,
    alignItems: "center",
  },
  preview: { width: "100%", height: 180, borderRadius: 10, marginTop: 12 },
  sizes: { marginTop: 8, color: "#3d3832" },
  queueTitle: { fontSize: 20, fontWeight: "700", marginBottom: 8, color: "#16382b" },
  card: {
    flexDirection: "row",
    gap: 12,
    backgroundColor: "white",
    borderRadius: 12,
    padding: 10,
    marginBottom: 10,
  },
  thumb: { width: 72, height: 72, borderRadius: 8, backgroundColor: "#ddd" },
  cardTitle: { fontWeight: "700", color: "#1f1a14" },
  cardMeta: { color: "#5b5146", marginTop: 2 },
  error: { color: "#9b2c2c", marginTop: 4 },
  retry: { color: "#1F4D3A", fontWeight: "700", marginTop: 6 },
  empty: { color: "#5b5146" },
});
