export function cardDates(date=new Date()){
 const anniversary=new Date(date);
 anniversary.setUTCFullYear(date.getUTCFullYear()+1);
 if(anniversary.getUTCMonth()!==date.getUTCMonth()) anniversary.setUTCDate(0);
 return {cardIssuedDate:date.toISOString().slice(0,10),cardExpiryDate:anniversary.toISOString().slice(0,10)};
}
export function validCard(person:{cardId?:string|null;cardIssuedDate?:string;cardExpiryDate?:string},day=new Date().toISOString().slice(0,10)){
 return Boolean(person.cardId && person.cardIssuedDate && person.cardExpiryDate && person.cardIssuedDate<=day && day<person.cardExpiryDate);
}
export function paidCard(schoolId:string){
 return {schoolId,month:'Carte scolaire',status:'paid',currency:'CDF',deletedAt:null};
}
export function cardPayment(schoolId:string,academicYear:string){
 return {...paidCard(schoolId),cardIssuedDate:null,
   OR:[{academicYear}, {academicYear:'',createdAt:{gt:new Date(Date.now()-365*86400000)}}]};
}
export function studentName(person:{fullName:string;postName?:string|null}){
 const post=person.postName?.trim();
 return post&&!person.fullName.toLowerCase().includes(post.toLowerCase())?person.fullName.trim()+' '+post:person.fullName.trim();
}
