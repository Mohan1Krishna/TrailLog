import { ActivityIndicator, Image, Pressable, Text, TextInput, View } from "react-native";
import { formatBytes } from "../../upload/formatBytes";
import { styles } from "../styles";

type Props = {
  caption: string;
  busy: boolean;
  preview: string | null;
  sizes: { original: number; compressed: number } | null;
  onCaptionChange: (value: string) => void;
  onTakePhoto: () => void;
  onPickPhoto: () => void;
};

export function CapturePanel({
  caption,
  busy,
  preview,
  sizes,
  onCaptionChange,
  onTakePhoto,
  onPickPhoto,
}: Props) {
  return (
    <View style={styles.panel}>
      <Text style={styles.panelTitle}>New photo</Text>
      <TextInput
        value={caption}
        onChangeText={onCaptionChange}
        placeholder="Short caption"
        placeholderTextColor="#8a8178"
        style={styles.input}
      />
      <View style={styles.row}>
        <Pressable style={styles.primaryButton} onPress={onTakePhoto}>
          <Text style={styles.primaryButtonText}>Take photo</Text>
        </Pressable>
        <Pressable style={styles.primaryButton} onPress={onPickPhoto}>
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
  );
}
