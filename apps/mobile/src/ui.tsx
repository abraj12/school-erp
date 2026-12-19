import type { ReactNode } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View, type StyleProp, type TextStyle } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

export const color = { ink: '#1b2430', muted: '#5b6675', line: '#d9dee5', page: '#f6f4ef', card: '#ffffff', brand: '#1f4e5f', brandInk: '#ffffff', ok: '#1d6b43', warn: '#8a5a00', bad: '#a32727', soft: '#e7eef0' };

export function Screen({ children, scroll = true }: { children: ReactNode; scroll?: boolean }) {
  const body = <View style={s.body}>{children}</View>;
  return <SafeAreaView style={s.page} edges={['top', 'left', 'right']}>{scroll ? <ScrollView contentContainerStyle={s.scroll} keyboardShouldPersistTaps="handled">{body}</ScrollView> : body}</SafeAreaView>;
}
export const H1 = ({ children }: { children: ReactNode }) => <Text accessibilityRole="header" style={s.h1}>{children}</Text>;
export const H2 = ({ children }: { children: ReactNode }) => <Text accessibilityRole="header" style={s.h2}>{children}</Text>;
export const P = ({ children, muted, style }: { children: ReactNode; muted?: boolean; style?: StyleProp<TextStyle> }) => <Text style={[s.p, muted && { color: color.muted }, style]}>{children}</Text>;
export const Card = ({ children }: { children: ReactNode }) => <View style={s.card}>{children}</View>;

export function Btn({ label, onPress, kind = 'primary', disabled }: { label: string; onPress: () => void; kind?: 'primary' | 'quiet' | 'danger'; disabled?: boolean }) {
  const bg = kind === 'primary' ? color.brand : kind === 'danger' ? color.bad : 'transparent';
  const fg = kind === 'quiet' ? color.brand : color.brandInk;
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ disabled: !!disabled }} disabled={disabled} onPress={onPress} style={({ pressed }) => [s.btn, { backgroundColor: bg, opacity: disabled ? 0.5 : pressed ? 0.85 : 1, borderColor: kind === 'quiet' ? color.brand : bg }]}>
      <Text style={[s.btnText, { color: fg }]}>{label}</Text>
    </Pressable>
  );
}

/** A choice among a few: the chosen one is filled. */
export function Choice<T extends string>({ value, options, onChange }: { value: T | null; options: { value: T; label: string }[]; onChange: (v: T) => void }) {
  return (
    <View style={s.choices}>
      {options.map((o) => (
        <Pressable key={o.value} accessibilityRole="button" accessibilityState={{ selected: value === o.value }} onPress={() => onChange(o.value)} style={[s.choice, value === o.value && { backgroundColor: color.brand, borderColor: color.brand }]}>
          <Text style={[s.choiceText, value === o.value && { color: color.brandInk }]}>{o.label}</Text>
        </Pressable>
      ))}
    </View>
  );
}

export const Pill = ({ text, tone = 'soft' }: { text: string; tone?: 'soft' | 'warn' | 'bad' | 'ok' }) => (
  <View style={[s.pill, { backgroundColor: tone === 'soft' ? color.soft : tone === 'warn' ? '#fbefd5' : tone === 'bad' ? '#f6dcdc' : '#dcefe3' }]}>
    <Text style={{ color: tone === 'soft' ? color.ink : tone === 'warn' ? color.warn : tone === 'bad' ? color.bad : color.ok, fontSize: 13, fontWeight: '600' }}>{text}</Text>
  </View>
);

/** How old the phone's copy of the school's data is, in plain words. */
export function ago(iso: string | undefined, now = Date.now()): string {
  if (!iso) return 'never';
  const m = Math.max(0, Math.round((now - Date.parse(iso)) / 60_000));
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  return `${Math.round(h / 24)} days ago`;
}

const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: color.page },
  scroll: { flexGrow: 1 },
  body: { padding: 20, gap: 14 },
  h1: { fontSize: 26, fontWeight: '700', color: color.ink },
  h2: { fontSize: 18, fontWeight: '700', color: color.ink },
  p: { fontSize: 16, lineHeight: 23, color: color.ink },
  card: { backgroundColor: color.card, borderRadius: 14, borderWidth: 1, borderColor: color.line, padding: 16, gap: 8 },
  btn: { minHeight: 48, borderRadius: 12, borderWidth: 1.5, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 18 },
  btnText: { fontSize: 16, fontWeight: '700' },
  choices: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  choice: { minHeight: 44, minWidth: 44, borderRadius: 10, borderWidth: 1.5, borderColor: color.line, backgroundColor: color.card, paddingHorizontal: 14, alignItems: 'center', justifyContent: 'center' },
  choiceText: { fontSize: 15, fontWeight: '600', color: color.ink },
  pill: { alignSelf: 'flex-start', borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4 },
});
