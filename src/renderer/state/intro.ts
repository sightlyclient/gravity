import { create } from 'zustand';

/** Lets Settings open the first-run intro again, whatever the library holds. */
export const useIntro = create<{ requested: boolean }>(() => ({ requested: false }));
export const showIntro = () => useIntro.setState({ requested: true });
