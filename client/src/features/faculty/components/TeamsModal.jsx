import ProjectReviewOptions from "./ProjectReviewOptions";
import { hasProjectReviewOptions } from "../../../shared/utils/facultyReviewState";
import React, { useState } from 'react';
import Modal from '../../../shared/components/Modal';
import Button from '../../../shared/components/Button';
import RequestEditModal from './RequestEditModal';
import { MapPinIcon, CheckCircleIcon, UserGroupIcon, LockClosedIcon, LockOpenIcon, ClockIcon } from '@heroicons/react/24/outline';
import { isDeadlinePassed } from '../../../shared/utils/dateHelpers';
import Toast from '../../../shared/components/Toast';
import { findPPTApproval } from '../../../shared/utils/reviewHelpers';

const TeamsModal = ({ isOpen, onClose, review, onEnterMarks }) => {
  const [requestTeam, setRequestTeam] = useState(null);
  const [detailsTeam, setDetailsTeam] = useState(null);
  const [toast, setToast] = useState(null);

  const formatReviewDateTime = (value) => {
    if (!value) return null;
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return null;
    return date.toLocaleString('en-US', {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
  };

  if (!isOpen || !review) return null;

  const completedTeams = review.teams?.filter(t => t.marksEntered).length || 0;
  const totalTeams = review.teams?.length || 0;
  const isExpired = isDeadlinePassed(review.endDate);

  return (
    <>
      <Modal
        isOpen={isOpen && !detailsTeam}
        onClose={() => { setDetailsTeam(null); onClose(); }}
        size="lg"
        title={review.name}
      >
        <div className="p-6">
          {/* Header Info */}
          <div className="mb-6 pb-4 border-b">
            <div className="flex items-center justify-between text-sm text-gray-600">
              <span>Deadline: <span className={`font-semibold ${isExpired ? 'text-red-600' : 'text-gray-900'}`}>{new Date(review.endDate).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}</span></span>
              <span>Progress: <span className="font-semibold text-gray-900">{completedTeams}/{totalTeams} teams completed</span></span>
            </div>
            {isExpired && (
              <div className="mt-2 bg-orange-50 text-orange-800 text-xs px-3 py-2 rounded-md border border-orange-200 flex items-center gap-2">
                <LockClosedIcon className="w-4 h-4" />
                Grading is locked. Request edit access for changes.
              </div>
            )}
          </div>

          {/* Teams List */}
          <div className="space-y-3 max-h-96 overflow-y-auto">
            {review.teams?.map((team) => {
              const isLocked = isExpired && !team.isUnlocked;
              const isPending = team.requestStatus === 'pending';

              // PPT Approval Logic (using flexible matching for review names)
              const isPanelRole = team.role === 'panel' || (team.roleLabel && team.roleLabel.toLowerCase().includes('panel'));
              // review.id maps to reviewType in backend - use flexible matching
              const pptApprovalsArray = Array.isArray(team.pptApprovals) ? team.pptApprovals : [];
              const pptApproval = findPPTApproval(pptApprovalsArray, review.id);
              const isPPTApproved = pptApproval && pptApproval.isApproved;
              const isBlockedByPPT = isPanelRole && review.pptRequired && !isPPTApproved;

              const effectivelyLocked = !team.isUnlocked && (isLocked || team.marksEntered || (team.existingMeta && team.existingMeta.isSubmitted));

              return (
                <div
                  key={team.id}
                  className={`flex items-center justify-between p-4 border rounded-lg transition-all 
                        ${isLocked || isBlockedByPPT ? 'bg-slate-50 border-slate-200' : 'bg-white hover:border-blue-400 hover:shadow-sm'}`}
                >
                  <div className="flex items-center gap-3 flex-1">
                    <div className="flex-shrink-0">
                      {team.marksEntered ? (
                        <div className="w-10 h-10 bg-green-50 rounded-lg flex items-center justify-center border border-green-200">
                          <CheckCircleIcon className="w-6 h-6 text-green-600" />
                        </div>
                      ) : isPending ? (
                        <div className="w-10 h-10 bg-yellow-50 rounded-lg flex items-center justify-center border border-yellow-200">
                          <ClockIcon className="w-6 h-6 text-yellow-600" />
                        </div>
                      ) : isBlockedByPPT ? (
                        <div className="w-10 h-10 bg-orange-50 rounded-lg flex items-center justify-center border border-orange-200">
                          <LockClosedIcon className="w-5 h-5 text-orange-400" />
                        </div>
                      ) : isLocked ? (
                        <div className="w-10 h-10 bg-slate-100 rounded-lg flex items-center justify-center border border-slate-200">
                          <LockClosedIcon className="w-5 h-5 text-slate-400" />
                        </div>
                      ) : (
                        <div className="w-10 h-10 bg-blue-50 rounded-lg flex items-center justify-center border border-blue-200">
                          <UserGroupIcon className="w-6 h-6 text-blue-500" />
                        </div>
                      )}
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <div className={`font-semibold ${isLocked && !isPending ? 'text-slate-500' : 'text-gray-900'} break-words line-clamp-2 min-w-full sm:min-w-0`}>
                          {team.name}
                        </div>
                        {(team.roleLabel || team.role) && (
                          <span className={`px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide rounded border ${team.role === 'guide'
                            ? 'bg-purple-100 text-purple-700 border-purple-200'
                            : 'bg-emerald-100 text-emerald-700 border-emerald-200'
                            }`}>
                            {team.roleLabel || team.role}
                          </span>
                        )}
                        {team.isUnlocked && (
                          <span className="px-1.5 py-0.5 bg-green-100 text-green-700 text-[10px] font-bold uppercase tracking-wide rounded border border-green-200 flex items-center gap-1">
                            <LockOpenIcon className="w-3 h-3" /> Unlocked
                          </span>
                        )}
                        {isPending && (
                          <span className="px-1.5 py-0.5 bg-yellow-100 text-yellow-700 text-[10px] font-bold uppercase tracking-wide rounded border border-yellow-200 flex items-center gap-1">
                            <ClockIcon className="w-3 h-3" /> Request Pending
                          </span>
                        )}
                        {isBlockedByPPT && (
                          <span className="px-1.5 py-0.5 bg-orange-100 text-orange-700 text-[10px] font-bold uppercase tracking-wide rounded border border-orange-200">
                            PPT Approval Pending
                          </span>
                        )}
                      </div>
                      {team.projectTitle && 
                       team.name.toLowerCase().replace(/\s+/g, '') !== team.projectTitle.toLowerCase().replace(/\s+/g, '') && 
                       !team.name.toLowerCase().includes(team.projectTitle.toLowerCase().substring(0, 15)) && (
                        <div className="text-sm text-gray-500 line-clamp-2 break-words mt-1">{team.projectTitle}</div>
                      )}

                      {team.students?.length > 0 && (
                        <div className="my-2 grid grid-cols-1 gap-1 bg-slate-50 p-2 rounded-lg border border-slate-100">
                          {team.students.map(s => (
                            <div key={s.student_id} className="flex items-center justify-between text-xs">
                              <span className="font-medium text-slate-600 flex items-center gap-1.5">
                                <span className="w-1.5 h-1.5 rounded-full bg-slate-300"></span>
                                {s.student_name}
                                {s.roll_no && <span className="text-slate-500">({s.roll_no})</span>}
                              </span>
                              {s.existingMeta?.pat || s.isGuidePAT ? (
                                <span className="text-orange-600 bg-orange-50 px-1.5 py-0.5 rounded-md border border-orange-100 font-bold text-[10px] uppercase">
                                  PAT
                                </span>
                              ) : s.existingMeta?.attendance === 'absent' ? (
                                <span className="text-red-600 bg-red-50 px-1.5 py-0.5 rounded-md border border-red-100 font-bold text-[10px] uppercase">
                                  ABSENT
                                </span>
                              ) : team.marksEntered ? (
                                <span className="text-indigo-600 bg-indigo-50 px-1.5 py-0.5 rounded-md border border-indigo-100 font-bold">
                                  {s.totalMarks} / {s.maxTotalMarks}
                                </span>
                              ) : (
                                <span className="text-slate-400 italic text-[10px]">No marks</span>
                              )}
                            </div>
                          ))}
                        </div>
                      )}

                      <div className="flex items-center gap-3 mt-1 flex-wrap">
                        <div className="text-[11px] text-blue-600 bg-blue-50 px-2 py-0.5 rounded border border-blue-100 font-medium">
                          Panel: {team.panelName}
                        </div>
                        {team.venue && team.role !== 'guide' && (
                          <div className="text-[11px] text-slate-500 flex items-center gap-1">
                            <MapPinIcon className="w-3 h-3" /> {team.venue}
                          </div>
                        )}
                        {formatReviewDateTime(team.reviewDateTime) && (
                          <div className="text-[11px] text-slate-500 flex items-center gap-1">
                            <ClockIcon className="w-3 h-3" /> {formatReviewDateTime(team.reviewDateTime)}
                          </div>
                        )}

                        {team.sdgGoal && (
                          <div className="text-[10px] bg-emerald-100 text-emerald-800 border border-emerald-200 px-1.5 py-0.5 rounded font-medium flex gap-1 title={team.sdgGoal}">
                            SDG: {team.sdgGoal.length > 20 ? team.sdgGoal.substring(0, 17) + '...' : team.sdgGoal}
                          </div>
                        )}
                      </div>

                    </div>
                  </div>

                  <div className="flex shrink-0 flex-col items-end gap-2">
                    <Button
                      size="sm"
                      variant={
                        isPending ? 'secondary' :
                          isBlockedByPPT ? 'secondary' :
                            effectivelyLocked ? 'secondary' :
                              (team.marksEntered ? 'secondary' : 'primary')
                      }
                      className={
                        isPending ? 'text-yellow-700 border-yellow-200 bg-yellow-50 opacity-100 cursor-not-allowed' :
                          isBlockedByPPT ? 'text-orange-700 border-orange-200 bg-orange-50 opacity-100 cursor-not-allowed' :
                            effectivelyLocked ? 'text-orange-600 border-orange-200 hover:bg-orange-50' : ''
                      }
                      disabled={isPending || isBlockedByPPT}
                      title={isBlockedByPPT ? 'Guide must approve PPT first' : ''}
                      onClick={() => {
                        if (!isPending && !isBlockedByPPT) {
                          effectivelyLocked ? setRequestTeam(team) : onEnterMarks(team);
                        }
                      }}
                    >
                      {isPending ? 'Request Pending' :
                        isBlockedByPPT ? 'PPT Pending' :
                          (effectivelyLocked ? 'Request Edit' : (team.marksEntered ? 'Edit Marks' : 'Enter Marks'))}
                    </Button>
                    {hasProjectReviewOptions(review, team) && (
                      <Button size="sm" variant="secondary" onClick={() => setDetailsTeam(team)}>
                        Review Details
                      </Button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div >
      </Modal >

      {detailsTeam && (
        <Modal isOpen onClose={() => setDetailsTeam(null)} size="lg" title={detailsTeam.name}>
          <ProjectReviewOptions key={detailsTeam.id} review={review} team={detailsTeam} />
        </Modal>
      )}

      {requestTeam && (
        <RequestEditModal
          isOpen={true}
          onClose={() => setRequestTeam(null)}
          teamName={requestTeam.name}
          onConfirm={async (reason) => {
            try {
              if (!requestTeam.students || requestTeam.students.length === 0) {
                setToast({ type: 'error', message: 'No students in team to request edit for.' });
                return;
              }

              // Import API here or assume it's available in scope. 
              // Since 'api' is not imported in original snippet, we need to ensure it is available.
              // We will use dynamic import or ensure it is imported at top.
              const api = (await import('../../../services/api')).default;

              // Iterate and send request for EACH student
              const promises = requestTeam.students.map(student => {
                return api.post('/faculty/requests', {
                  student: student.student_id,
                  project: requestTeam.id,
                  reviewType: review.id,
                  facultyType: requestTeam.role,
                  requestType: 'mark_edit',
                  reason: reason
                });
              });

              await Promise.all(promises);

              setToast({ type: 'success', message: `Request sent for ${requestTeam.name}` });

              // Optimistically update
              requestTeam.requestStatus = 'pending';
              setRequestTeam(null);
            } catch (err) {
              console.error("Failed to send requests", err);
              setToast({ type: 'error', message: 'Failed to send request. ' + (err.response?.data?.message || err.message) });
            }
          }}
        />
      )}

      {toast && <Toast type={toast.type} message={toast.message} onClose={() => setToast(null)} />}
    </>
  );
};

export default TeamsModal;
