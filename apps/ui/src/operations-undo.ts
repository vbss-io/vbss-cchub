import { createContext, useContext } from "react";

export type OfferUndo = (decisionId: string, started: boolean) => void;

const UndoContext = createContext<OfferUndo | null>(null);

export const DecisionUndoProvider = UndoContext.Provider;

export const useDecisionUndo = (): OfferUndo | null => useContext(UndoContext);
