/**
 * A computer wants to send this phone files: Save or Decline each, or Save all. Offers that arrive
 * while the sheet is open join the list. Closing the sheet answers nothing: the offers wait in the
 * Transfers sheet until the computer takes them back (docs/file-transfer.md).
 */
import { useState } from 'react';
import { Platform, View } from 'react-native';

import { haptics } from '../../lib/haptics';
import { useLive } from '../../state/live';
import { transfers, useTransfers } from '../../transfer/app';
import type { IncomingOffer } from '../../transfer/controller';
import { GhostButton, PrimaryButton } from '../../ui/controls';
import { SoftRow } from '../../ui/moves';
import { Sheet, useLast } from '../../ui/Sheet';
import { Text } from '../../ui/Text';
import { Group, ROW_PAD } from '../settings/rows';
import { FileLine, MoreRow } from './parts';
import { firstOf, incomingSentence } from './view';

/** Offers drawn; the sheet names how many there are and answers them all. */
const OFFERS_SHOWN = 20;

const report = (err: unknown) => {
  haptics.error();
  useLive.getState().showToast({ tone: 'fail', title: "Couldn't answer the computer", detail: err instanceof Error ? err.message : String(err) });
};

const save = (offers: readonly IncomingOffer[]) => void transfers?.saveAll(offers.map((offer) => offer.offerId)).catch(report);
const decline = (offers: readonly IncomingOffer[]) => void transfers?.declineAll(offers.map((offer) => offer.offerId)).catch(report);

/** Where saved files land, in the words of each phone's own file app. */
export const SAVED_WHERE =
  Platform.OS === 'ios' ? 'Saved files go to the Files app, in On My iPhone > AuthDeck.' : 'Saved files go to Downloads, in the AuthDeck folder.';

export function IncomingSheet() {
  const allOffers = useTransfers((view) => view.incoming);
  // Offers set aside with the close button; a new offer opens the sheet again.
  const [setAside, setSetAside] = useState<ReadonlySet<string>>(new Set());
  const open = allOffers.filter((offer) => !setAside.has(offer.offerId));
  // Answered: the sheet leaves with what it was about.
  const offers = useLast(open.length > 0 ? open : null) ?? open;
  const only = offers.length === 1 ? offers[0]! : null;
  const { first, more } = firstOf(offers, OFFERS_SHOWN);
  const close = () => setSetAside(new Set(allOffers.map((offer) => offer.offerId)));
  return (
    <Sheet
      visible={open.length > 0}
      onClose={close}
      title={only ? 'Incoming file' : 'Incoming files'}
      maxWidth={600}
      footer={
        <View style={{ flexDirection: 'row', gap: 12 }}>
          <GhostButton grow label={only ? 'Decline' : 'Decline all'} onPress={() => decline(offers)} />
          <PrimaryButton
            grow
            label={only ? 'Save' : 'Save all'}
            icon="download"
            onPress={() => {
              haptics.tick();
              save(offers);
            }}
          />
        </View>
      }
    >
      <View style={{ gap: 8 }}>
        <Text accessibilityLiveRegion="polite">{offers.length > 0 ? `${incomingSentence(offers)}.` : ''}</Text>
        <Text variant="caption" tone="dim">
          {SAVED_WHERE}
        </Text>
      </View>
      {only ? null : (
        <Group>
          {first.map((offer) => (
            <SoftRow key={offer.offerId}>
              <OfferRow offer={offer} />
            </SoftRow>
          ))}
          {more > 0 ? <MoreRow count={more} /> : null}
        </Group>
      )}
    </Sheet>
  );
}

/** One answer for several offers. */
export function AnswerAll({ offers }: { offers: readonly IncomingOffer[] }) {
  return (
    <View style={{ flexDirection: 'row', gap: 12 }}>
      <GhostButton grow label="Decline all" onPress={() => decline(offers)} />
      <GhostButton grow label="Save all" icon="download" onPress={() => save(offers)} />
    </View>
  );
}

export function OfferRow({ offer }: { offer: IncomingOffer }) {
  return (
    <View style={{ gap: 8, paddingHorizontal: ROW_PAD, paddingVertical: 10 }}>
      <FileLine name={offer.name} size={offer.size} />
      <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 10 }}>
        <GhostButton small label="Decline" accessibilityLabel={`Decline ${offer.name}`} onPress={() => decline([offer])} />
        <GhostButton small label="Save" accessibilityLabel={`Save ${offer.name}`} icon="download" onPress={() => save([offer])} />
      </View>
    </View>
  );
}
