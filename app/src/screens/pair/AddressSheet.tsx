/** Type the computer's address when it isn't found on the network (and always on the web). */
import { useState } from 'react';
import { View } from 'react-native';

import { haptics } from '../../lib/haptics';
import { outsideNetworkMessage } from '../../net/addresses';
import { askHello, isAllowedHost, parseAddress } from '../../net/discovery';
import { defaultPort } from '../../net/testOverrides';
import { Field, PrimaryButton } from '../../ui/controls';
import { Sheet } from '../../ui/Sheet';
import { Text } from '../../ui/Text';
import type { PairTarget } from './pairing';
import { noAgentWords } from './reachWords';

/** Long enough for a slow Wi-Fi hop, short enough that a typo fails quickly. */
const CHECK_TIMEOUT_MS = 4000;

export function AddressSheet({
  visible,
  onClose,
  onFound,
}: {
  visible: boolean;
  onClose: () => void;
  onFound: (target: PairTarget) => void;
}) {
  const [text, setText] = useState('');
  const [checking, setChecking] = useState(false);
  const [problem, setProblem] = useState<{ title: string; detail?: string } | null>(null);

  const check = async () => {
    const address = parseAddress(text);
    if (!address) {
      haptics.error();
      setProblem({ title: 'Type an address like 192.168.1.24, or 192.168.1.24:47474 if AuthDeck Agent uses another port.' });
      return;
    }
    if (!isAllowedHost(address.host)) {
      haptics.error();
      setProblem({ title: outsideNetworkMessage(address.host) });
      return;
    }
    setChecking(true);
    setProblem(null);
    const hello = await askHello(address.host, address.port, CHECK_TIMEOUT_MS);
    setChecking(false);
    if (typeof hello === 'string') {
      haptics.error();
      setProblem(noAgentWords(hello, `${address.host}:${address.port}`));
      return;
    }
    haptics.success();
    onFound({
      name: hello.name,
      platform: hello.platform,
      hosts: [address.host],
      port: hello.port ?? address.port,
      agentId: hello.agentId,
      startedFrom: 'address',
    });
  };

  return (
    <Sheet
      visible={visible}
      onClose={onClose}
      title="Enter the address"
      subtitle="AuthDeck Agent shows it on your computer, below the PIN."
      maxWidth={560}
      footer={<PrimaryButton label={checking ? 'Checking' : 'Find computer'} busy={checking} icon="search" onPress={() => void check()} />}
    >
      <View style={{ gap: 12 }}>
        <Field
          label="Address"
          value={text}
          onChangeText={(t) => {
            setText(t);
            setProblem(null);
          }}
          placeholder={`192.168.1.24:${defaultPort()}`}
          autoCapitalize="none"
          keyboardType="url"
          returnKeyType="go"
          autoFocus
          onSubmitEditing={() => void check()}
        />
        {problem ? (
          <View style={{ gap: 4 }} accessibilityLiveRegion="polite">
            <Text tone="danger">{problem.title}</Text>
            {problem.detail ? <Text tone="dim">{problem.detail}</Text> : null}
          </View>
        ) : (
          <Text tone="dim">{`You can leave out :${defaultPort()} at the end.`}</Text>
        )}
      </View>
    </Sheet>
  );
}
