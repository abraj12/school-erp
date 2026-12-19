import { useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { Job } from '../../src/screens/detail';
import { useApp } from '../../src/state';
import { Card, Choice, color, P } from '../../src/ui';

type Meal = 'BREAKFAST' | 'LUNCH' | 'SNACKS' | 'DINNER';
const mealNow = (): Meal => {
  const h = Number(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hour12: false, timeZone: 'Asia/Kolkata' }).format(new Date()));
  return h < 10 ? 'BREAKFAST' : h < 15 ? 'LUNCH' : h < 18 ? 'SNACKS' : 'DINNER';
};

export default function Meals() {
  const { venueId } = useLocalSearchParams<{ venueId: string }>();
  const { data, enqueue } = useApp();
  const venue = data?.venues.find((v) => v.id === venueId);
  const [meal, setMeal] = useState<Meal>(mealNow());
  const [served, setServed] = useState<Record<string, true>>({});

  return (
    <Job title={venue ? venue.name : 'Meals'} found={!!venue}>
      {venue ? (
        <>
          <Choice<Meal> value={meal} onChange={setMeal} options={[{ value: 'BREAKFAST', label: 'Breakfast' }, { value: 'LUNCH', label: 'Lunch' }, { value: 'SNACKS', label: 'Snacks' }, { value: 'DINNER', label: 'Dinner' }]} />
          <P muted>Tap a child once they have been served. A child scanned twice counts once.</P>
          {venue.subscribers.map((st) => {
            const key = `${meal}:${st.id}`;
            return (
              <Pressable key={st.id} accessibilityRole="button" accessibilityLabel={`${st.name}: ${served[key] ? 'served' : 'not served'}`} onPress={() => { setServed((x) => ({ ...x, [key]: true })); void enqueue('MEAL_SERVED', { venueId: venue.id, studentId: st.id, meal }); }}>
                <Card>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                    <Text style={{ fontSize: 17, color: color.ink, flex: 1 }}>{st.name}</Text>
                    <Text style={{ fontWeight: '700', color: served[key] ? color.ok : color.muted }}>{served[key] ? 'Served' : 'Tap to serve'}</Text>
                  </View>
                </Card>
              </Pressable>
            );
          })}
        </>
      ) : null}
    </Job>
  );
}
