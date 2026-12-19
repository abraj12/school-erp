import { useState } from 'react';
import { Text, TextInput, View } from 'react-native';
import { Job } from '../src/screens/detail';
import { useApp } from '../src/state';
import { Btn, Card, color, H2, P, Pill } from '../src/ui';

export default function Gate() {
  const { data, enqueue } = useApp();
  const [typed, setTyped] = useState('');
  const [sent, setSent] = useState<Record<string, string>>({});
  const passes = (data?.gatePasses ?? []).filter((p) => p.passNo.toLowerCase().includes(typed.trim().toLowerCase()));

  const scan = async (id: string, direction: 'out' | 'in') => {
    setSent((x) => ({ ...x, [id]: direction === 'out' ? 'Let out' : 'Back in' }));
    await enqueue('GATE_PASS', { passId: id, direction });
  };

  return (
    <Job title="Gate passes" found>
      <P muted>Type the number on the slip. The school checks every scan again when it arrives, so a pass cancelled in the meantime is refused and recorded.</P>
      <TextInput accessibilityLabel="Pass number" value={typed} onChangeText={setTyped} autoCapitalize="characters" placeholder="GP/2026/00012" style={{ minHeight: 48, borderWidth: 1.5, borderColor: color.line, borderRadius: 10, paddingHorizontal: 12, fontSize: 16, backgroundColor: '#fff' }} />
      {passes.length === 0 ? <P>No usable pass matches.</P> : null}
      {passes.map((p) => (
        <Card key={p.id}>
          <H2>{p.person}</H2>
          <Text style={{ color: color.muted }}>{p.passNo} · valid until {new Date(p.validUntil).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' })}</Text>
          {sent[p.id] ? <Pill tone="ok" text={`${sent[p.id]} · saved on this phone`} /> : null}
          <View style={{ flexDirection: 'row', gap: 10 }}>
            {p.status === 'APPROVED' ? <Btn label="Let out" onPress={() => void scan(p.id, 'out')} /> : null}
            {p.status === 'USED_OUT' && p.kind === 'STAFF_EXIT' ? <Btn label="Back in" onPress={() => void scan(p.id, 'in')} /> : null}
          </View>
        </Card>
      ))}
    </Job>
  );
}
