function generateId() {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

export function initSession() {
  return {
    session_id: generateId(),
    attempt_number: 1,
    max_attempts: 5,
    status: 'running',
    history: [],
    recurring_issues: [],
    original_list: [],
  };
}

export function updateSession(session, attemptResult) {
  session.history.push(attemptResult);
  session.attempt_number += 1;

  if (attemptResult.issues && attemptResult.issues.length === 0) {
    session.status = 'success';
  } else if (session.attempt_number > session.max_attempts) {
    session.status = 'failed';
  }

  const last = session.history.at(-1);
  const prev = session.history.at(-2);

  if (last && prev && last.issues && prev.issues) {
    const lastTypes = new Set(last.issues.map((i) => i.type));
    session.recurring_issues = prev.issues
      .filter((i) => lastTypes.has(i.type))
      .map((i) => i.type);
  } else {
    session.recurring_issues = [];
  }

  return session;
}
