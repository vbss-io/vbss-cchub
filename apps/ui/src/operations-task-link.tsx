import { createContext, useContext } from "react";

const TaskLink = createContext<((taskId: string) => void) | null>(null);

export const TaskLinkProvider = TaskLink.Provider;

export const useTaskLink = (): ((taskId: string) => void) | null => useContext(TaskLink);
