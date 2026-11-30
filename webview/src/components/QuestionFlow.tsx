import { useState } from 'react';
import type { QuestionAnswer, QuestionRequest } from '@shared/protocol';
import { QuestionTool } from './agent-elements/question/question-tool';
import { questionPartFor, toProtocolAnswer } from '@/lib/agentElementsAdapter';

/**
 * Upstream's QuestionTool walks questions one at a time and reports each answer
 * on its own, while the host resolves a request with every answer at once. This
 * owns the index, accumulates the answers, and submits once they are all in.
 * Mount it with key={request.id} so a new request starts clean.
 */
export function QuestionFlow({
  request,
  onSubmit,
}: {
  request: QuestionRequest;
  onSubmit: (answers: QuestionAnswer[]) => void;
}) {
  const total = request.questions.length;
  const [index, setIndex] = useState(1);
  const [answers, setAnswers] = useState<Record<number, QuestionAnswer>>({});

  const part = questionPartFor(request, {
    index,
    onSubmitAnswer: (questionIndex, answer) => {
      const question = request.questions[questionIndex - 1];
      if (!question) return;
      const merged = { ...answers, [questionIndex]: toProtocolAnswer(question.id, answer) };
      setAnswers(merged);
      if (Object.keys(merged).length >= total) {
        onSubmit(
          request.questions.map((item, position) => merged[position + 1] ?? { kind: 'skip', questionId: item.id }),
        );
      }
    },
    onNextQuestion: (questionIndex) => setIndex(Math.min(total, questionIndex + 1)),
  });

  return <QuestionTool part={part} />;
}
